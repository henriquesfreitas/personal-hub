import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS_DIR.parent
OS_UPDATE_SCRIPT = SCRIPTS_DIR / "os-security-update.sh"
DOCKER_UPDATE_SCRIPT = SCRIPTS_DIR / "update-docker-images.sh"
GITIGNORE = REPO_ROOT / ".gitignore"


def extract_bash_function(script_text: str, name: str) -> str:
    match = re.search(rf"(?ms)^{re.escape(name)}\(\)\s*\{{.*?^\}}", script_text)
    if not match:
        raise AssertionError(f"Could not find bash function {name}()")
    return match.group(0)


class OpsLockHandlingStaticTests(unittest.TestCase):
    def test_docker_update_lock_lives_in_project_dir_and_is_gitignored(self) -> None:
        docker_script = DOCKER_UPDATE_SCRIPT.read_text(encoding="utf-8")
        self.assertIn('LOCK_FILE="$PROJECT_DIR/.docker-update.lock"', docker_script)
        self.assertNotIn('LOCK_FILE="/tmp/', docker_script)

        gitignore_lines = {
            line.strip()
            for line in GITIGNORE.read_text(encoding="utf-8").splitlines()
            if line.strip() and not line.strip().startswith("#")
        }
        self.assertIn(".docker-update.lock", gitignore_lines)

    def test_docker_update_bounds_pulls_and_compose_wait_with_timeout(self) -> None:
        docker_script = DOCKER_UPDATE_SCRIPT.read_text(encoding="utf-8")
        self.assertIn('timeout 300 "${COMPOSE[@]}" pull --quiet postgres nginx', docker_script)
        self.assertIn("timeout 300 docker pull -q certbot/certbot:latest", docker_script)
        self.assertIn('timeout 180 "${COMPOSE[@]}" up -d --no-deps --wait postgres', docker_script)
        self.assertIn('timeout 180 "${COMPOSE[@]}" up -d --no-deps --wait nginx', docker_script)

    def test_os_security_update_opens_locks_readonly_and_distinguishes_timeout(self) -> None:
        os_script = OS_UPDATE_SCRIPT.read_text(encoding="utf-8")
        wait_fn = extract_bash_function(os_script, "wait_for_lock")

        # Must open existing regular file read-only on fd 8 (O_RDONLY, no O_CREAT)
        # so Linux fs.protected_regular=2 never rejects root inspecting a non-root file.
        self.assertIn("8<\"$path\"", wait_fn)
        self.assertIn("-E 75", wait_fn)
        self.assertIn('"$lock_rc" -eq 75', wait_fn)
        self.assertNotIn('flock -s -w 300 "$path"', wait_fn)
        self.assertIn("lock check error", wait_fn)

        # Checks both the current project-dir lock and the legacy /tmp lock path.
        self.assertIn('wait_for_lock "$PROJECT_DIR/backups/.backup.lock"', os_script)
        self.assertIn('wait_for_lock "$PROJECT_DIR/.docker-update.lock"', os_script)
        self.assertIn('wait_for_lock "/tmp/finance-manager-docker-update.lock"', os_script)


@unittest.skipUnless(
    sys.platform.startswith("linux") and shutil.which("bash") and shutil.which("flock"),
    "Requires Linux bash and flock",
)
class WaitForLockBehavioralTests(unittest.TestCase):
    def setUp(self) -> None:
        self.wait_fn = extract_bash_function(
            OS_UPDATE_SCRIPT.read_text(encoding="utf-8"),
            "wait_for_lock",
        )
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp_dir.cleanup)

    def _run_wait_for_lock(self, lock_path: Path, wait_secs: int = 1) -> subprocess.CompletedProcess[str]:
        harness = "\n".join(
            [
                "set -uo pipefail",
                'notify_error() { printf "NOTIFY_TITLE=%s\\nNOTIFY_DETAILS=%s\\n" "$1" "$2"; }',
                self.wait_fn,
                f'OS_UPDATE_LOCK_WAIT_SECONDS={wait_secs} wait_for_lock "$1" "Docker image update"',
            ]
        )
        return subprocess.run(
            ["bash", "-c", harness, "--", str(lock_path)],
            capture_output=True,
            text=True,
            check=False,
        )

    def test_unlocked_existing_file_succeeds_immediately(self) -> None:
        lock_file = Path(self.tmp_dir.name) / ".docker-update.lock"
        lock_file.write_text("", encoding="utf-8")

        res = self._run_wait_for_lock(lock_file)
        self.assertEqual(res.returncode, 0, msg=res.stdout + res.stderr)
        self.assertEqual(res.stdout, "")

    def test_missing_or_symlink_lock_file_is_skipped(self) -> None:
        missing = Path(self.tmp_dir.name) / "missing.lock"
        res_missing = self._run_wait_for_lock(missing)
        self.assertEqual(res_missing.returncode, 0)

        target = Path(self.tmp_dir.name) / "real.lock"
        target.write_text("", encoding="utf-8")
        symlink = Path(self.tmp_dir.name) / "link.lock"
        symlink.symlink_to(target)
        res_link = self._run_wait_for_lock(symlink)
        self.assertEqual(res_link.returncode, 0)

    def test_exclusively_held_lock_reports_still_running_timeout(self) -> None:
        lock_file = Path(self.tmp_dir.name) / ".docker-update.lock"
        lock_file.write_text("", encoding="utf-8")

        holder = subprocess.Popen(
            ["flock", "-x", str(lock_file), "sleep", "5"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            # Wait briefly until holder acquires the lock.
            subprocess.run(
                [
                    "bash",
                    "-c",
                    'for _ in $(seq 1 20); do flock -n -s "$1" true 2>/dev/null || exit 0; sleep 0.05; done; exit 1',
                    "--",
                    str(lock_file),
                ],
                check=True,
            )
            res = self._run_wait_for_lock(lock_file, wait_secs=1)
        finally:
            holder.terminate()
            holder.wait(timeout=5)

        self.assertEqual(res.returncode, 1)
        self.assertIn("NOTIFY_TITLE=Scheduled reboot deferred (Docker image update still running)", res.stdout)
        self.assertIn("Timed out waiting 1s", res.stdout)

    def test_unreadable_file_reports_lock_check_error_not_timeout(self) -> None:
        if os.geteuid() == 0:
            self.skipTest("chmod 000 does not deny read for root")

        lock_file = Path(self.tmp_dir.name) / ".docker-update.lock"
        lock_file.write_text("", encoding="utf-8")
        lock_file.chmod(0o000)
        try:
            res = self._run_wait_for_lock(lock_file, wait_secs=1)
        finally:
            lock_file.chmod(0o600)

        self.assertEqual(res.returncode, 1)
        self.assertIn("NOTIFY_TITLE=Scheduled reboot deferred (Docker image update lock check error)", res.stdout)
        self.assertIn("Unexpected error", res.stdout)
        self.assertNotIn("no stderr output", res.stdout)
        self.assertNotIn("Timed out waiting", res.stdout)


if __name__ == "__main__":
    unittest.main()
