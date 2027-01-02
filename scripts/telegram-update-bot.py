#!/usr/bin/env python3
"""Receive tightly scoped production update commands from Telegram."""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any


PROJECT_DIR = Path(__file__).resolve().parent.parent
SERVICE_NAME = "finance-manager-telegram-update-bot"
REQUIRED_ENV_KEYS = ("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "TELEGRAM_ALLOWED_USER_ID")
OPTIONAL_ENV_KEYS = (
    "AUTO_DEPLOY_ENABLED",
    "AUTO_DEPLOY_POLL_SECONDS",
    "AUTO_DEPLOY_RUN_TESTS",
    "AUTO_DEPLOY_REQUIRE_CI",
)
ENV_KEYS = REQUIRED_ENV_KEYS + OPTIONAL_ENV_KEYS
DEFAULT_AUTO_DEPLOY_POLL_SECONDS = 60
MIN_AUTO_DEPLOY_POLL_SECONDS = 10
MODES = {"auto", "frontend", "backend", "both", "both-migrate", "test"}
MODE_SERVICES = {
    "frontend": "client",
    "backend": "server",
    "both": "server and client",
    "both-migrate": "server and client",
}
STEP_LABELS = {
    "pull": "Pulling latest code from origin/master",
    "pull_client": "Pulling prebuilt client image",
    "pull_server": "Pulling prebuilt server image",
    "pull_both": "Pulling prebuilt server and client images",
    "build_client": "Building client image",
    "build_server": "Building server image",
    "build_both": "Building server and client images",
    "migrate": "Applying Prisma database migrations",
    "start": "Starting the updated services",
    "nginx": "Testing and reloading Nginx",
    "cron": "Updating production cron schedules",
    "test_build": "Building the isolated production test image",
    "test_run": "Running the production test suite",
}
VALID_STEPS = {
    "pull",
    "pull_images",
    "pull_client",
    "pull_server",
    "pull_both",
    "build",
    "build_client",
    "build_server",
    "build_both",
    "migrate",
    "start",
    "nginx",
    "cron",
    "restart",
    "test_build",
    "test_run",
}
HELP_TEXT = (
    "Available commands:\n"
    "/show price\n"
    "/show concursos\n"
    "/show promos\n"
    "/show events\n"
    "/show streaming\n"
    "/update auto\n"
    "/update pull\n"
    "/update restart\n"
    "/update telegram\n"
    "/update test\n"
    "/update frontend\n"
    "/update backend\n"
    "/update both\n"
    "/update both-migrate\n"
    "/help"
)
LOG = logging.getLogger("telegram_update_bot")


def _is_git_sha(value: Any) -> bool:
    return isinstance(value, str) and bool(re.fullmatch(r"[0-9a-f]{40}", value))


def _parse_bool(value: str, *, default: bool, key_name: str) -> bool:
    normalized = value.strip().lower()
    if not normalized:
        return default
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise ValueError(f"{key_name} must be a boolean value (true/false)")


class TelegramApiError(RuntimeError):
    """A Telegram request failed without exposing its token or response body."""


def _read_dotenv(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError as error:
        raise ValueError(f"Could not read {path}") from error

    for raw_line in lines:
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].lstrip()
        key, separator, value = line.partition("=")
        if not separator or key.strip() not in ENV_KEYS:
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        else:
            value = re.split(r"\s+#", value, maxsplit=1)[0].rstrip()
        values[key.strip()] = value
    return values


@dataclass(frozen=True)
class BotConfig:
    token: str
    chat_id: int
    allowed_user_id: int
    project_dir: Path
    update_script: Path
    offset_path: Path
    auto_deploy_enabled: bool = True
    auto_deploy_poll_seconds: int = DEFAULT_AUTO_DEPLOY_POLL_SECONDS
    auto_deploy_run_tests: bool = False
    auto_deploy_require_ci: bool = True

    @property
    def deploy_state_path(self) -> Path:
        return self.offset_path.parent / "auto-deploy-state.json"

    @classmethod
    def load(cls, project_dir: Path = PROJECT_DIR) -> "BotConfig":
        file_values = _read_dotenv(project_dir / ".env")
        values = {key: os.environ.get(key, file_values.get(key, "")).strip() for key in ENV_KEYS}
        missing = [key for key in REQUIRED_ENV_KEYS if not values[key]]
        if missing:
            raise ValueError(f"Missing required setting(s): {', '.join(missing)}")
        try:
            chat_id = int(values["TELEGRAM_CHAT_ID"])
            allowed_user_id = int(values["TELEGRAM_ALLOWED_USER_ID"])
        except ValueError as error:
            raise ValueError("TELEGRAM_CHAT_ID and TELEGRAM_ALLOWED_USER_ID must be numeric IDs") from error

        auto_deploy_enabled = _parse_bool(
            values["AUTO_DEPLOY_ENABLED"],
            default=True,
            key_name="AUTO_DEPLOY_ENABLED",
        )
        auto_deploy_run_tests = _parse_bool(
            values["AUTO_DEPLOY_RUN_TESTS"],
            default=False,
            key_name="AUTO_DEPLOY_RUN_TESTS",
        )
        auto_deploy_require_ci = _parse_bool(
            values["AUTO_DEPLOY_REQUIRE_CI"],
            default=True,
            key_name="AUTO_DEPLOY_REQUIRE_CI",
        )
        raw_poll_seconds = values["AUTO_DEPLOY_POLL_SECONDS"]
        if not raw_poll_seconds:
            auto_deploy_poll_seconds = DEFAULT_AUTO_DEPLOY_POLL_SECONDS
        else:
            try:
                auto_deploy_poll_seconds = int(raw_poll_seconds)
            except ValueError as error:
                raise ValueError("AUTO_DEPLOY_POLL_SECONDS must be a positive integer") from error
            if auto_deploy_poll_seconds < MIN_AUTO_DEPLOY_POLL_SECONDS:
                raise ValueError(f"AUTO_DEPLOY_POLL_SECONDS must be at least {MIN_AUTO_DEPLOY_POLL_SECONDS}")

        state_directory = Path(
            os.environ.get("STATE_DIRECTORY")
            or os.environ.get("TELEGRAM_BOT_STATE_DIR")
            or "/var/lib/finance-manager-telegram-bot"
        )
        return cls(
            token=values["TELEGRAM_BOT_TOKEN"],
            chat_id=chat_id,
            allowed_user_id=allowed_user_id,
            project_dir=project_dir,
            update_script=project_dir / "scripts" / "update-prod.sh",
            offset_path=state_directory / "update-offset",
            auto_deploy_enabled=auto_deploy_enabled,
            auto_deploy_poll_seconds=auto_deploy_poll_seconds,
            auto_deploy_run_tests=auto_deploy_run_tests,
            auto_deploy_require_ci=auto_deploy_require_ci,
        )


class GitMonitor:
    def __init__(self, project_dir: Path) -> None:
        self.project_dir = project_dir

    def _run_git(self, *args: str, timeout: int = 30) -> subprocess.CompletedProcess[str]:
        env = os.environ.copy()
        env["GIT_TERMINAL_PROMPT"] = "0"
        return subprocess.run(
            ["git", *args],
            cwd=self.project_dir,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=timeout,
        )

    def current_branch(self) -> str | None:
        result = self._run_git("branch", "--show-current", timeout=10)
        if result.returncode != 0:
            return None
        branch = result.stdout.strip()
        return branch or None

    def current_head(self) -> str | None:
        result = self._run_git("rev-parse", "HEAD", timeout=10)
        if result.returncode != 0:
            return None
        sha = result.stdout.strip()
        return sha if _is_git_sha(sha) else None

    def fetch_remote_master(self) -> str | None:
        branch = self.current_branch()
        if branch != "master":
            LOG.warning("Skipping auto-deploy poll: expected branch 'master', found %r", branch)
            return None
        fetch = self._run_git("fetch", "--quiet", "origin", "master", timeout=30)
        if fetch.returncode != 0:
            LOG.warning(
                "git fetch origin master failed (exit code %s): %s",
                fetch.returncode,
                fetch.stderr.strip()[:300],
            )
            return None
        resolved = self._run_git("rev-parse", "FETCH_HEAD", timeout=10)
        if resolved.returncode != 0:
            return None
        sha = resolved.stdout.strip()
        return sha if _is_git_sha(sha) else None

    def commit_summaries(self, base_sha: str | None, target_sha: str | None, limit: int = 5) -> list[str]:
        if not target_sha:
            return []
        rev_range = f"{base_sha}..{target_sha}" if base_sha else target_sha
        result = self._run_git("log", f"--max-count={limit}", "--format=%h %s", rev_range, timeout=10)
        if result.returncode != 0:
            return []
        return [line.strip() for line in result.stdout.splitlines() if line.strip()]

    def github_repo_slug(self) -> str | None:
        result = self._run_git("remote", "get-url", "origin", timeout=10)
        if result.returncode != 0:
            return None
        remote_url = result.stdout.strip()
        slug: str | None = None
        for prefix in ("git@github.com:", "ssh://git@github.com/", "https://github.com/", "http://github.com/"):
            if remote_url.startswith(prefix):
                slug = remote_url[len(prefix) :]
                break
        if not slug:
            return None
        if slug.endswith(".git"):
            slug = slug[:-4]
        slug = slug.rstrip("/")
        return slug if re.fullmatch(r"[A-Za-z0-9._-]+/[A-Za-z0-9._-]+", slug) else None

    def ci_status(self, sha: str) -> tuple[str, str]:
        """Return (state, html_url) for GitHub Actions ci.yml on a push commit."""
        if not _is_git_sha(sha):
            return ("unknown", "")
        slug = self.github_repo_slug()
        if not slug:
            return ("not_github", "")
        url = (
            f"https://api.github.com/repos/{slug}/actions/workflows/"
            f"ci.yml/runs?head_sha={sha}&event=push&per_page=5"
        )
        headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": "finance-manager-vps-deploy",
        }
        gh_token = os.environ.get("GITHUB_TOKEN", "").strip()
        if gh_token:
            headers["Authorization"] = f"Bearer {gh_token}"
        request = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                payload = json.loads(response.read(512 * 1024).decode("utf-8", errors="replace"))
        except (urllib.error.URLError, TimeoutError, ValueError, OSError):
            return ("unknown", "")

        if not isinstance(payload, dict):
            return ("unknown", "")

        runs = payload.get("workflow_runs")
        if not isinstance(runs, list) or not runs:
            return ("none", "")

        latest = runs[0]
        if not isinstance(latest, dict):
            return ("unknown", "")
        status = str(latest.get("status") or "").lower()
        conclusion = str(latest.get("conclusion") or "").lower()
        html_url = str(latest.get("html_url") or "")

        if status in {"queued", "in_progress", "waiting", "requested", "pending"}:
            return ("running", html_url)
        if conclusion == "success":
            return ("success", html_url)
        if conclusion in {"failure", "timed_out", "startup_failure", "action_required"}:
            return ("failed", html_url)
        if conclusion == "cancelled":
            return ("cancelled", html_url)
        return ("unknown", html_url)


class TelegramApi:
    def __init__(self, token: str) -> None:
        self._base_url = f"https://api.telegram.org/bot{token}/"

    def call(self, method: str, payload: dict[str, Any]) -> Any:
        request = urllib.request.Request(
            self._base_url + method,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                result = json.loads(response.read())
        except (urllib.error.URLError, TimeoutError, ValueError, OSError):
            raise TelegramApiError(f"Telegram {method} request failed") from None
        if not isinstance(result, dict) or not result.get("ok"):
            raise TelegramApiError(f"Telegram {method} request was rejected")
        return result.get("result")

    def get_me(self) -> dict[str, Any]:
        result = self.call("getMe", {})
        if not isinstance(result, dict):
            raise TelegramApiError("Telegram getMe returned an invalid response")
        return result

    def get_webhook_info(self) -> dict[str, Any]:
        result = self.call("getWebhookInfo", {})
        if not isinstance(result, dict):
            raise TelegramApiError("Telegram getWebhookInfo returned an invalid response")
        return result

    def get_updates(self, offset: int, timeout: int) -> list[dict[str, Any]]:
        result = self.call(
            "getUpdates",
            {"offset": offset, "timeout": timeout, "allowed_updates": ["message"]},
        )
        if not isinstance(result, list):
            raise TelegramApiError("Telegram getUpdates returned an invalid response")
        return [update for update in result if isinstance(update, dict)]

    def send_message(self, chat_id: int, text: str) -> None:
        self.call("sendMessage", {"chat_id": chat_id, "text": text[:3900]})


class TelegramUpdateBot:
    def __init__(
        self,
        config: BotConfig,
        api: Any,
        command_prefix: list[str] | None = None,
        price_command_prefix: list[str] | None = None,
        concursos_command_prefix: list[str] | None = None,
        promos_command_prefix: list[str] | None = None,
        events_command_prefix: list[str] | None = None,
        streaming_command_prefix: list[str] | None = None,
        git_monitor: Any = None,
        restart_command_prefix: list[str] | None = None,
    ) -> None:
        self.config = config
        self.api = api
        self.command_prefix = command_prefix or ["/bin/bash", str(config.update_script)]
        self.price_command_prefix = price_command_prefix or [
            "/bin/bash",
            str(config.project_dir / "scripts" / "check-price-targets.sh"),
            "--stdout",
        ]
        self.concursos_command_prefix = concursos_command_prefix or [
            "/bin/bash",
            str(config.project_dir / "scripts" / "check-concursos.sh"),
            "--stdout",
        ]
        self.promos_command_prefix = promos_command_prefix or [
            "/bin/bash",
            str(config.project_dir / "scripts" / "check-promotions.sh"),
            "--stdout",
        ]
        self.events_command_prefix = events_command_prefix or [
            "/bin/bash",
            str(config.project_dir / "scripts" / "check-corporate-events.sh"),
            "--stdout",
        ]
        self.streaming_command_prefix = streaming_command_prefix or [
            "/bin/bash",
            str(config.project_dir / "scripts" / "check-streaming.sh"),
            "--stdout",
        ]
        self.git_monitor = git_monitor if git_monitor is not None else GitMonitor(config.project_dir)
        self.restart_command_prefix = restart_command_prefix or [
            "sudo",
            "-n",
            "/usr/bin/systemctl",
            "--no-block",
            "restart",
            SERVICE_NAME,
        ]
        self.bot_username: str | None = None
        self._state_lock = threading.Lock()
        self._busy = False
        self._stop_event = threading.Event()
        self._poll_wakeup = threading.Event()
        self._waiting_ci_sha: str | None = None

    def notify(self, text: str) -> None:
        try:
            self.api.send_message(self.config.chat_id, text[:3900])
        except Exception:
            LOG.exception("Could not send a Telegram status message")

    @staticmethod
    def _is_integer(value: Any) -> bool:
        return isinstance(value, int) and not isinstance(value, bool)

    def _is_authorized(self, message: Any) -> bool:
        if not isinstance(message, dict):
            return False
        chat = message.get("chat")
        sender = message.get("from")
        return (
            isinstance(chat, dict)
            and isinstance(sender, dict)
            and chat.get("type") == "private"
            and self._is_integer(chat.get("id"))
            and self._is_integer(sender.get("id"))
            and chat["id"] == self.config.chat_id
            and sender["id"] == self.config.allowed_user_id
            and sender.get("is_bot") is not True
        )

    def _command_parts(self, text: str) -> list[str] | None:
        parts = text.strip().split()
        if not parts or not parts[0].startswith("/"):
            return None
        command = parts[0][1:]
        if "@" in command:
            command_name, target_username = command.rsplit("@", 1)
            if not self.bot_username or target_username.casefold() != self.bot_username.casefold():
                return None
            parts[0] = "/" + command_name
        return parts

    @property
    def _restart_request_path(self) -> Path:
        return self.config.offset_path.parent / "restart-requested"

    def handle_message(self, message: Any) -> None:
        if not self._is_authorized(message):
            return
        text = message.get("text")
        if not isinstance(text, str):
            return
        parts = self._command_parts(text)
        if parts is None:
            return
        command = parts[0].lower()
        if command == "/help":
            self.notify(HELP_TEXT if len(parts) == 1 else f"Usage: /help\n\n{HELP_TEXT}")
            return
        if command == "/show":
            if len(parts) == 2 and parts[1].lower() == "price":
                self.start_price_report()
            elif len(parts) == 2 and parts[1].lower() == "concursos":
                self.start_concursos_report()
            elif len(parts) == 2 and parts[1].lower() == "promos":
                self.start_promos_report()
            elif len(parts) == 2 and parts[1].lower() == "events":
                self.start_events_report()
            elif len(parts) == 2 and parts[1].lower() == "streaming":
                self.start_streaming_report()
            else:
                self.notify("Usage: /show <price|concursos|promos|events|streaming>")
            return
        if command != "/update":
            self.notify(HELP_TEXT)
            return
        if len(parts) != 2 or (parts[1] not in MODES and parts[1] not in {"pull", "restart", "telegram"}):
            self.notify(
                f"Usage: /update <auto|pull|restart|telegram|test|frontend|backend|both|both-migrate>\n\n{HELP_TEXT}"
            )
            return
        if parts[1] == "telegram":
            self.start_telegram_restart()
            return
        if parts[1] == "auto":
            self.start_auto_deploy(manual=True)
            return
        self.start_update(parts[1])

    def start_telegram_restart(self) -> None:
        with self._state_lock:
            already_running = self._busy
            if not already_running:
                self._busy = True
        if already_running:
            self.notify("A production operation is already running. Please wait for it to finish.")
            return
        self.notify("⏳ Telegram bot restart requested. I’ll report the service status after restarting.")
        threading.Thread(target=self._restart_telegram_service, daemon=True).start()

    def _restart_telegram_service(self, *, release_busy_on_failure: bool = True) -> bool:
        marker = self._restart_request_path
        restart_requested = False
        try:
            marker.parent.mkdir(parents=True, exist_ok=True)
            marker.write_text("requested\n", encoding="ascii")
            subprocess.run(
                list(self.restart_command_prefix),
                check=True,
                capture_output=True,
                text=True,
                timeout=10,
            )
            restart_requested = True
        except Exception as error:
            marker.unlink(missing_ok=True)
            LOG.exception("Could not request Telegram bot service restart")
            detail = self._redact(str(error), self.config.token)[:800]
            self.notify(f"❌ Telegram bot restart request failed.\n{detail}")
        finally:
            if not restart_requested and release_busy_on_failure:
                with self._state_lock:
                    self._busy = False
                self._poll_wakeup.set()
        return restart_requested

    def start_price_report(self) -> None:
        with self._state_lock:
            already_running = self._busy
            if not already_running:
                self._busy = True
        if already_running:
            self.notify("A production operation is already running. Please wait for it to finish.")
            return
        self.notify("⏳ Checking current prices against your targets.")
        threading.Thread(target=self._run_price_report, daemon=True).start()

    def _run_price_report(self) -> None:
        try:
            result = subprocess.run(
                list(self.price_command_prefix),
                cwd=self.config.project_dir,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=120,
            )
            output = (result.stdout or "").strip()
            if result.returncode != 0:
                details = self._redact((result.stderr or output).strip(), self.config.token)
                if len(details) > 1800:
                    details = "…\n" + details[-1800:]
                suffix = f"\n\nLast output:\n{details}" if details else ""
                self.notify(f"❌ Price target check failed (exit code {result.returncode}).{suffix}")
            elif not output:
                self.notify("No price target data was returned.")
            else:
                self.notify(output)
        except subprocess.TimeoutExpired:
            self.notify("❌ Price target check timed out.")
        except Exception as error:
            LOG.exception("Price target report failed")
            detail = self._redact(str(error), self.config.token)[:800]
            self.notify(f"❌ Price target check failed.\n{detail}")
        finally:
            with self._state_lock:
                self._busy = False
            self._poll_wakeup.set()

    def start_concursos_report(self) -> None:
        with self._state_lock:
            already_running = self._busy
            if not already_running:
                self._busy = True
        if already_running:
            self.notify("A production operation is already running. Please wait for it to finish.")
            return
        self.notify("⏳ Loading active IT concursos.")
        threading.Thread(target=self._run_concursos_report, daemon=True).start()

    def _run_concursos_report(self) -> None:
        try:
            result = subprocess.run(
                list(self.concursos_command_prefix),
                cwd=self.config.project_dir,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=120,
            )
            output = (result.stdout or "").strip()
            if result.returncode != 0:
                details = self._redact((result.stderr or output).strip(), self.config.token)
                if len(details) > 1800:
                    details = "…\n" + details[-1800:]
                suffix = f"\n\nLast output:\n{details}" if details else ""
                self.notify(f"❌ Concursos report failed (exit code {result.returncode}).{suffix}")
            elif not output:
                self.notify("No concursos data was returned.")
            else:
                self.notify(output)
        except subprocess.TimeoutExpired:
            self.notify("❌ Concursos report timed out.")
        except Exception as error:
            LOG.exception("Concursos report failed")
            detail = self._redact(str(error), self.config.token)[:800]
            self.notify(f"❌ Concursos report failed.\n{detail}")
        finally:
            with self._state_lock:
                self._busy = False
            self._poll_wakeup.set()

    def start_promos_report(self) -> None:
        with self._state_lock:
            already_running = self._busy
            if not already_running:
                self._busy = True
        if already_running:
            self.notify("A production operation is already running. Please wait for it to finish.")
            return
        self.notify("⏳ Loading promotion price alerts.")
        threading.Thread(target=self._run_promos_report, daemon=True).start()

    def _run_promos_report(self) -> None:
        try:
            result = subprocess.run(
                list(self.promos_command_prefix),
                cwd=self.config.project_dir,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=120,
            )
            output = (result.stdout or "").strip()
            if result.returncode != 0:
                details = self._redact((result.stderr or output).strip(), self.config.token)
                if len(details) > 1800:
                    details = "…\n" + details[-1800:]
                suffix = f"\n\nLast output:\n{details}" if details else ""
                self.notify(f"❌ Promotions report failed (exit code {result.returncode}).{suffix}")
            elif not output:
                self.notify("No promotion data was returned.")
            else:
                self.notify(output)
        except subprocess.TimeoutExpired:
            self.notify("❌ Promotions report timed out.")
        except Exception as error:
            LOG.exception("Promotions report failed")
            detail = self._redact(str(error), self.config.token)[:800]
            self.notify(f"❌ Promotions report failed.\n{detail}")
        finally:
            with self._state_lock:
                self._busy = False
            self._poll_wakeup.set()

    def start_events_report(self) -> None:
        with self._state_lock:
            already_running = self._busy
            if not already_running:
                self._busy = True
        if already_running:
            self.notify("A production operation is already running. Please wait for it to finish.")
            return
        self.notify("⏳ Loading pending corporate events.")
        threading.Thread(target=self._run_events_report, daemon=True).start()

    def _run_events_report(self) -> None:
        try:
            result = subprocess.run(
                list(self.events_command_prefix),
                cwd=self.config.project_dir,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=120,
            )
            output = (result.stdout or "").strip()
            if result.returncode != 0:
                details = self._redact((result.stderr or output).strip(), self.config.token)
                if len(details) > 1800:
                    details = "…\n" + details[-1800:]
                suffix = f"\n\nLast output:\n{details}" if details else ""
                self.notify(f"❌ Corporate events report failed (exit code {result.returncode}).{suffix}")
            elif not output:
                self.notify("No corporate events data was returned.")
            else:
                self.notify(output)
        except subprocess.TimeoutExpired:
            self.notify("❌ Corporate events report timed out.")
        except Exception as error:
            LOG.exception("Corporate events report failed")
            detail = self._redact(str(error), self.config.token)[:800]
            self.notify(f"❌ Corporate events report failed.\n{detail}")
        finally:
            with self._state_lock:
                self._busy = False
            self._poll_wakeup.set()

    def start_streaming_report(self) -> None:
        with self._state_lock:
            already_running = self._busy
            if not already_running:
                self._busy = True
        if already_running:
            self.notify("A production operation is already running. Please wait for it to finish.")
            return
        self.notify("⏳ Loading streaming catalog and watchlist status.")
        threading.Thread(target=self._run_streaming_report, daemon=True).start()

    def _run_streaming_report(self) -> None:
        try:
            result = subprocess.run(
                list(self.streaming_command_prefix),
                cwd=self.config.project_dir,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=120,
            )
            output = (result.stdout or "").strip()
            if result.returncode != 0:
                details = self._redact((result.stderr or output).strip(), self.config.token)
                if len(details) > 1800:
                    details = "…\n" + details[-1800:]
                suffix = f"\n\nLast output:\n{details}" if details else ""
                self.notify(f"❌ Streaming report failed (exit code {result.returncode}).{suffix}")
            elif not output:
                self.notify("No streaming catalog data was returned.")
            else:
                self.notify(output)
        except subprocess.TimeoutExpired:
            self.notify("❌ Streaming report timed out.")
        except Exception as error:
            LOG.exception("Streaming report failed")
            detail = self._redact(str(error), self.config.token)[:800]
            self.notify(f"❌ Streaming report failed.\n{detail}")
        finally:
            with self._state_lock:
                self._busy = False
            self._poll_wakeup.set()

    def _step_label(self, mode: str, step: str) -> str:
        if mode == "pull":
            return "Pulling latest code from origin/master"
        if mode == "restart":
            return "Restarting all production Compose services"
        if mode == "test":
            return STEP_LABELS.get(step, "Running the production test suite")
        if step == "pull_images":
            return f"Pulling prebuilt {MODE_SERVICES[mode]} image(s)"
        if step == "build":
            return f"Building {MODE_SERVICES[mode]} image(s)"
        return STEP_LABELS.get(step, "Checking deployment prerequisites")

    def start_update(self, mode: str) -> None:
        with self._state_lock:
            already_running = self._busy
            if not already_running:
                self._busy = True
        if already_running:
            self.notify("A production update is already running. Please wait for it to finish.")
            return

        if mode == "pull":
            self.notify("⏳ Git pull accepted. Checking the master branch and pulling origin/master.")
        elif mode == "restart":
            self.notify("⏳ Restart accepted. Restarting production Compose services without pulling or building.")
        elif mode == "test":
            self.notify("⏳ Production test run accepted. Building the isolated test image; live services will not be changed.")
        else:
            self.notify(f"⏳ Update {mode} accepted. Starting deployment checks.")
        worker = threading.Thread(target=self._run_update, args=(mode,), daemon=True)
        worker.start()

    @staticmethod
    def _redact(line: str, token: str) -> str:
        redacted = line.replace(token, "[redacted]") if token else line
        # Redact credentials inside connection URIs (e.g. postgresql://user:pass@host/db)
        redacted = re.sub(
            r"(?i)\b((?:postgres(?:ql)?|https?|redis|amqps?)://[^:\s/@]+:)([^@\s/]+)(@)",
            r"\1[redacted]\3",
            redacted,
        )
        # Redact Bearer and Basic authorization tokens
        redacted = re.sub(
            r"(?i)\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+",
            r"\1 [redacted]",
            redacted,
        )
        # Redact Telegram bot API tokens embedded in URLs (bot<id>:<secret>)
        redacted = re.sub(
            r"\bbot\d+:[A-Za-z0-9_-]{10,}",
            "bot[redacted]",
            redacted,
        )
        # Redact Resend (re_*) and Google/Gemini (AIza*) API keys
        redacted = re.sub(r"\bre_[A-Za-z0-9_]{8,}\b", "[redacted]", redacted)
        redacted = re.sub(r"\bAIza[0-9A-Za-z_-]{20,}\b", "[redacted]", redacted)
        return re.sub(
            r"(?i)\b(password|passwd|secret|token|api[_-]?key)\b(\s*[=:]\s*)[^\s&\"']+",
            r"\1\2[redacted]",
            redacted,
        )

    def _run_update(self, mode: str) -> None:
        current_step = "preflight"
        output_tail: deque[str] = deque(maxlen=16)
        exit_code: int | None = None
        deployed_sha: str | None = None
        try:
            child_environment = os.environ.copy()
            child_environment["GIT_TERMINAL_PROMPT"] = "0"
            process = subprocess.Popen(
                [*self.command_prefix, mode],
                cwd=self.config.project_dir,
                env=child_environment,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )
            assert process.stdout is not None
            with process.stdout:
                for raw_line in process.stdout:
                    line = self._redact(raw_line.rstrip(), self.config.token)
                    if not line:
                        continue
                    LOG.info("update[%s] %s", mode, line)
                    if line.startswith("BOT_DEPLOYED_SHA:"):
                        candidate_sha = line.partition(":")[2].strip()
                        if _is_git_sha(candidate_sha):
                            deployed_sha = candidate_sha
                    elif line.startswith("BOT_STEP:"):
                        candidate = line.partition(":")[2]
                        if candidate in VALID_STEPS:
                            current_step = candidate
                            operation = "Git pull" if mode == "pull" else f"Update {mode}"
                            if mode == "restart":
                                operation = "Container restart"
                            elif mode == "test":
                                operation = "Production tests"
                            self.notify(f"🔄 {operation}: {self._step_label(mode, current_step)}.")
                    else:
                        output_tail.append(line)
            exit_code = process.wait()
            if exit_code == 0:
                if deployed_sha:
                    self._record_deploy_state(last_deployed_sha=deployed_sha, last_attempted_sha=deployed_sha)
                if mode == "pull":
                    self.notify("✅ Git pull finished successfully. No containers were built or restarted.")
                elif mode == "restart":
                    self.notify("✅ Production Compose services restarted successfully.")
                elif mode == "test":
                    self.notify("✅ Production tests passed.")
                else:
                    self.notify(f"✅ Update {mode} finished successfully.")
            else:
                tail = "\n".join(output_tail)
                if len(tail) > 1800:
                    tail = "…\n" + tail[-1800:]
                details = f"\n\nLast output:\n{tail}" if tail else ""
                operation = "Git pull" if mode == "pull" else f"Update {mode}"
                if mode == "restart":
                    operation = "Container restart"
                elif mode == "test":
                    operation = "Production tests"
                self.notify(
                    f"❌ {operation} failed during {self._step_label(mode, current_step)} "
                    f"(exit code {exit_code}).{details}"
                )
        except Exception as error:
            LOG.exception("Update worker failed for mode %s", mode)
            detail = self._redact(str(error), self.config.token)[:800]
            operation = "Git pull" if mode == "pull" else f"Update {mode}"
            if mode == "restart":
                operation = "Container restart"
            elif mode == "test":
                operation = "Production tests"
            self.notify(f"❌ {operation} failed during {self._step_label(mode, current_step)}.\n{detail}")
        finally:
            with self._state_lock:
                self._busy = False
            self._poll_wakeup.set()

    def _load_deploy_state(self) -> dict[str, str | None]:
        path = self.config.deploy_state_path
        empty_state: dict[str, str | None] = {
            "last_deployed_sha": None,
            "last_attempted_sha": None,
            "last_ci_failed_sha": None,
        }
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return empty_state
        except (OSError, ValueError):
            LOG.warning("Auto-deploy state file is unreadable; reinitializing from HEAD")
            return empty_state
        if not isinstance(raw, dict):
            return empty_state
        last_deployed = raw.get("last_deployed_sha")
        last_attempted = raw.get("last_attempted_sha")
        last_ci_failed = raw.get("last_ci_failed_sha")
        return {
            "last_deployed_sha": last_deployed if _is_git_sha(last_deployed) else None,
            "last_attempted_sha": last_attempted if _is_git_sha(last_attempted) else None,
            "last_ci_failed_sha": last_ci_failed if _is_git_sha(last_ci_failed) else None,
        }

    def _save_deploy_state(self, state: dict[str, str | None]) -> None:
        path = self.config.deploy_state_path
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary_name: str | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w", encoding="utf-8", dir=path.parent, prefix=".auto-deploy-state-", delete=False
            ) as temporary:
                json.dump(state, temporary)
                temporary.write("\n")
                temporary.flush()
                os.fsync(temporary.fileno())
                temporary_name = temporary.name
            os.chmod(temporary_name, 0o600)
            os.replace(temporary_name, path)
        finally:
            if temporary_name and os.path.exists(temporary_name):
                os.unlink(temporary_name)

    def _record_deploy_state(
        self,
        *,
        last_deployed_sha: str | None = None,
        last_attempted_sha: str | None = None,
        last_ci_failed_sha: str | None = None,
        clear_ci_failed: bool = False,
    ) -> None:
        state = self._load_deploy_state()
        if last_deployed_sha and _is_git_sha(last_deployed_sha):
            state["last_deployed_sha"] = last_deployed_sha
            state["last_ci_failed_sha"] = None
        if last_attempted_sha and _is_git_sha(last_attempted_sha):
            state["last_attempted_sha"] = last_attempted_sha
        if clear_ci_failed:
            state["last_ci_failed_sha"] = None
        elif last_ci_failed_sha and _is_git_sha(last_ci_failed_sha):
            state["last_ci_failed_sha"] = last_ci_failed_sha
        self._save_deploy_state(state)

    def initialize_deploy_state(self) -> dict[str, str | None]:
        state = self._load_deploy_state()
        if state["last_deployed_sha"] is not None:
            return state
        head = self.git_monitor.current_head()
        if head:
            state = {
                "last_deployed_sha": head,
                "last_attempted_sha": head,
                "last_ci_failed_sha": None,
            }
            self._save_deploy_state(state)
        return state

    def start_auto_deploy(
        self,
        *,
        manual: bool,
        base_sha: str | None = None,
        expected_target_sha: str | None = None,
    ) -> bool:
        with self._state_lock:
            already_running = self._busy
            if not already_running:
                self._busy = True
        if already_running:
            if manual:
                self.notify("A production update is already running. Please wait for it to finish.")
            return False

        if manual:
            state = self._load_deploy_state()
            if base_sha is None:
                base_sha = state["last_deployed_sha"]
            self.notify("⏳ Smart auto-deploy accepted. Checking origin/master and changed files.")
        else:
            range_label = (
                f"{base_sha[:7]}..{expected_target_sha[:7]}"
                if base_sha and expected_target_sha
                else (expected_target_sha[:7] if expected_target_sha else "origin/master")
            )
            commits = self.git_monitor.commit_summaries(base_sha, expected_target_sha, limit=5)
            commit_block = ""
            if commits:
                sanitized_commits = [self._redact(item, self.config.token) for item in commits]
                commit_block = "\n" + "\n".join(f"• {item}" for item in sanitized_commits)
            self.notify(
                f"🚀 Auto-deploy: New commit(s) detected on origin/master ({range_label}).{commit_block}\n"
                "Starting smart deployment."
            )

        worker = threading.Thread(
            target=self._run_auto_deploy,
            args=(base_sha, expected_target_sha, manual),
            daemon=True,
        )
        worker.start()
        return True

    def _run_post_deploy_tests(self, short_sha: str) -> None:
        current_step = "test_build"
        output_tail: deque[str] = deque(maxlen=16)
        label_suffix = f" ({short_sha})" if short_sha else ""
        try:
            child_environment = os.environ.copy()
            child_environment["GIT_TERMINAL_PROMPT"] = "0"
            process = subprocess.Popen(
                [*self.command_prefix, "test"],
                cwd=self.config.project_dir,
                env=child_environment,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )
            assert process.stdout is not None
            with process.stdout:
                for raw_line in process.stdout:
                    line = self._redact(raw_line.rstrip(), self.config.token)
                    if not line:
                        continue
                    LOG.info("post-deploy-tests %s", line)
                    if line.startswith("BOT_STEP:"):
                        candidate = line.partition(":")[2]
                        if candidate in {"test_build", "test_run"}:
                            current_step = candidate
                            self.notify(f"🔄 Post-deploy tests: {self._step_label('test', current_step)}.")
                    else:
                        output_tail.append(line)
            exit_code = process.wait()
            if exit_code == 0:
                self.notify(f"✅ Post-deploy tests passed{label_suffix}.")
            else:
                tail = "\n".join(output_tail)
                if len(tail) > 1800:
                    tail = "…\n" + tail[-1800:]
                details = f"\n\nLast output:\n{tail}" if tail else ""
                self.notify(
                    f"❌ Post-deploy tests failed during {self._step_label('test', current_step)} "
                    f"(exit code {exit_code}).{details}"
                )
        except Exception as error:
            LOG.exception("Post-deploy tests worker failed")
            detail = self._redact(str(error), self.config.token)[:800]
            self.notify(
                f"❌ Post-deploy tests failed during {self._step_label('test', current_step)}.\n{detail}"
            )

    def _run_auto_deploy(
        self,
        base_sha: str | None,
        expected_target_sha: str | None,
        manual: bool,
    ) -> None:
        current_step = "preflight"
        output_tail: deque[str] = deque(maxlen=16)
        target_sha: str | None = expected_target_sha
        deployed_sha: str | None = None
        plan: str | None = None
        needs_tests = False
        needs_bot_restart = False
        restarting_bot = False
        try:
            child_environment = os.environ.copy()
            child_environment["GIT_TERMINAL_PROMPT"] = "0"
            child_environment["AUTO_DEPLOY_RUN_TESTS"] = "true" if self.config.auto_deploy_run_tests else "false"
            if base_sha:
                child_environment["AUTO_DEPLOY_FROM_SHA"] = base_sha
            process = subprocess.Popen(
                [*self.command_prefix, "auto"],
                cwd=self.config.project_dir,
                env=child_environment,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )
            assert process.stdout is not None
            with process.stdout:
                for raw_line in process.stdout:
                    line = self._redact(raw_line.rstrip(), self.config.token)
                    if not line:
                        continue
                    LOG.info("update[auto] %s", line)
                    if line.startswith("BOT_TARGET_SHA:"):
                        candidate_sha = line.partition(":")[2].strip()
                        if _is_git_sha(candidate_sha):
                            target_sha = candidate_sha
                    elif line.startswith("BOT_DEPLOYED_SHA:"):
                        candidate_sha = line.partition(":")[2].strip()
                        if _is_git_sha(candidate_sha):
                            deployed_sha = candidate_sha
                    elif line.startswith("BOT_PLAN:"):
                        plan = line.partition(":")[2].strip()
                        if plan and plan != "none":
                            self.notify(f"📋 Auto-deploy plan: {plan}.")
                    elif line.startswith("BOT_NEEDS_TESTS:"):
                        needs_tests = line.partition(":")[2].strip() == "1"
                    elif line.startswith("BOT_RESTART_BOT:"):
                        needs_bot_restart = line.partition(":")[2].strip() == "1"
                    elif line.startswith("BOT_STEP:"):
                        candidate = line.partition(":")[2]
                        if candidate in VALID_STEPS:
                            current_step = candidate
                            self.notify(f"🔄 Auto-deploy: {self._step_label('auto', current_step)}.")
                    else:
                        output_tail.append(line)
            exit_code = process.wait()
            if exit_code != 0:
                if target_sha:
                    # Record the attempted commit without advancing last_deployed_sha so
                    # the poller won't retry the same broken commit in a loop, while a
                    # subsequent fix commit still diffs from the last successful deploy.
                    self._record_deploy_state(last_attempted_sha=target_sha)
                tail = "\n".join(output_tail)
                if len(tail) > 1800:
                    tail = "…\n" + tail[-1800:]
                details = f"\n\nLast output:\n{tail}" if tail else ""
                self.notify(
                    f"❌ Auto-deploy failed during {self._step_label('auto', current_step)} "
                    f"(exit code {exit_code}).{details}"
                )
                return

            final_sha = deployed_sha or target_sha
            if final_sha:
                self._record_deploy_state(last_deployed_sha=final_sha, last_attempted_sha=final_sha)
            short_sha = final_sha[:7] if final_sha else ""
            label_suffix = f" ({short_sha})" if short_sha else ""

            has_newer_push = False
            if self.config.auto_deploy_enabled and final_sha:
                newer_sha = self.git_monitor.fetch_remote_master()
                has_newer_push = bool(newer_sha and newer_sha != final_sha)

            should_run_tests = needs_tests and self.config.auto_deploy_run_tests

            if plan == "none":
                if manual:
                    self.notify(
                        f"✅ Auto-deploy{label_suffix}: Already up to date — no rebuild, migration, or tests needed."
                    )
                else:
                    self.notify(
                        f"✅ Auto-deploy: Pulled {short_sha or 'latest'} — no container rebuild, migration, or tests needed."
                    )
            elif should_run_tests and not has_newer_push:
                self.notify(
                    f"✅ Auto-deploy finished successfully{label_suffix}. Running post-deploy tests next."
                )
            elif should_run_tests and has_newer_push:
                self.notify(
                    f"✅ Auto-deploy finished successfully{label_suffix}. "
                    "Newer commit(s) arrived during deploy — deploying latest changes before running tests."
                )
            elif has_newer_push:
                self.notify(
                    f"✅ Auto-deploy finished successfully{label_suffix}. "
                    "Newer commit(s) arrived during deploy — starting next deploy shortly."
                )
            else:
                self.notify(f"✅ Auto-deploy finished successfully{label_suffix}.")

            if should_run_tests and not has_newer_push:
                self._run_post_deploy_tests(short_sha)

            if needs_bot_restart:
                self.notify("⏳ Auto-deploy updated the Telegram bot. Restarting the bot service now.")
                restarting_bot = self._restart_telegram_service(release_busy_on_failure=False)
        except Exception as error:
            LOG.exception("Auto-deploy worker failed")
            if target_sha:
                self._record_deploy_state(last_attempted_sha=target_sha)
            detail = self._redact(str(error), self.config.token)[:800]
            self.notify(
                f"❌ Auto-deploy failed during {self._step_label('auto', current_step)}.\n{detail}"
            )
        finally:
            if not restarting_bot:
                with self._state_lock:
                    self._busy = False
                self._poll_wakeup.set()

    def poll_git_once(self) -> bool:
        with self._state_lock:
            if self._busy:
                return False
        state = self.initialize_deploy_state()
        remote_sha = self.git_monitor.fetch_remote_master()
        if not remote_sha:
            return False
        if remote_sha == state["last_deployed_sha"] or remote_sha == state["last_attempted_sha"]:
            return False
        if self.config.auto_deploy_require_ci and hasattr(self.git_monitor, "ci_status"):
            ci_state, ci_url = self.git_monitor.ci_status(remote_sha)
            if ci_state in {"failed", "cancelled"}:
                self._waiting_ci_sha = None
                # Track CI failure notifications separately from last_attempted_sha so a
                # subsequent CI rerun turning green still auto-deploys this commit.
                if state.get("last_ci_failed_sha") != remote_sha:
                    self._record_deploy_state(last_ci_failed_sha=remote_sha)
                    url_suffix = f"\nRun: {ci_url}" if ci_url else ""
                    self.notify(
                        f"⛔ Auto-deploy skipped ({remote_sha[:7]}): GitHub Actions CI {ci_state}. "
                        f"Production was not updated.{url_suffix}"
                    )
                return False
            if ci_state not in {"success", "not_github"}:
                if self._waiting_ci_sha != remote_sha:
                    LOG.info(
                        "Deferring auto-deploy for %s until GitHub Actions CI passes (current state: %s)",
                        remote_sha[:7],
                        ci_state,
                    )
                    self._waiting_ci_sha = remote_sha
                return False
            self._waiting_ci_sha = None
            if state.get("last_ci_failed_sha") == remote_sha:
                self._record_deploy_state(clear_ci_failed=True)
        return self.start_auto_deploy(
            manual=False,
            base_sha=state["last_deployed_sha"],
            expected_target_sha=remote_sha,
        )

    def _poll_git_loop(self) -> None:
        LOG.info(
            "Auto-deploy poller started (checking origin/master every %ss)",
            self.config.auto_deploy_poll_seconds,
        )
        while not self._stop_event.is_set():
            try:
                self.poll_git_once()
            except Exception:
                LOG.exception("Auto-deploy git poll failed; will retry on next cycle")
            self._poll_wakeup.wait(timeout=self.config.auto_deploy_poll_seconds)
            self._poll_wakeup.clear()

    def _load_offset(self) -> int | None:
        try:
            value = self.config.offset_path.read_text(encoding="ascii").strip()
            offset = int(value)
        except FileNotFoundError:
            return None
        except (OSError, ValueError) as error:
            raise RuntimeError("The Telegram update offset state file is invalid or unreadable") from error
        if offset < 0:
            raise RuntimeError("The Telegram update offset state file contains a negative offset")
        return offset

    def _save_offset(self, offset: int) -> None:
        path = self.config.offset_path
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary_name: str | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w", encoding="ascii", dir=path.parent, prefix=".update-offset-", delete=False
            ) as temporary:
                temporary.write(f"{offset}\n")
                temporary.flush()
                os.fsync(temporary.fileno())
                temporary_name = temporary.name
            os.chmod(temporary_name, 0o600)
            os.replace(temporary_name, path)
        finally:
            if temporary_name and os.path.exists(temporary_name):
                os.unlink(temporary_name)

    def initialize_offset(self) -> int:
        saved = self._load_offset()
        if saved is not None:
            return saved

        # On first install, discard queued pre-install updates so old commands
        # cannot unexpectedly trigger a production deployment.
        pending = self.api.get_updates(offset=-1, timeout=0)
        latest_update = max(
            (update["update_id"] for update in pending if self._is_integer(update.get("update_id"))),
            default=-1,
        )
        offset = latest_update + 1
        self._save_offset(offset)
        return offset

    def verify_polling_available(self) -> None:
        webhook = self.api.get_webhook_info()
        if webhook.get("url"):
            raise RuntimeError(
                "This Telegram bot already has a webhook configured. Remove or migrate that webhook "
                "before starting the long-polling update bot."
            )

    def run_forever(self) -> None:
        while True:
            try:
                me = self.api.get_me()
                username = me.get("username")
                self.bot_username = username if isinstance(username, str) else None
                self.verify_polling_available()
                offset = self.initialize_offset()
                self._report_pending_telegram_restart()
                break
            except TelegramApiError:
                LOG.exception("Telegram startup check failed; retrying shortly")
                time.sleep(5)
        LOG.info("Telegram update bot is polling for authorized commands")

        if self.config.auto_deploy_enabled:
            self.initialize_deploy_state()
            threading.Thread(target=self._poll_git_loop, daemon=True).start()

        try:
            while True:
                try:
                    updates = self.api.get_updates(offset=offset, timeout=50)
                    for update in updates:
                        update_id = update.get("update_id")
                        if not self._is_integer(update_id):
                            continue
                        offset = update_id + 1
                        self._save_offset(offset)
                        self.handle_message(update.get("message"))
                except TelegramApiError:
                    LOG.exception("Telegram polling failed; retrying shortly")
                    time.sleep(5)
        finally:
            self._stop_event.set()
            self._poll_wakeup.set()

    def _report_pending_telegram_restart(self) -> None:
        marker = self._restart_request_path
        if not marker.exists():
            return
        try:
            result = subprocess.run(
                ["sudo", "-n", "/usr/bin/systemctl", "status", "--no-pager", "--lines=0", SERVICE_NAME],
                check=False,
                capture_output=True,
                text=True,
                timeout=10,
            )
            status = self._redact((result.stdout or result.stderr).strip(), self.config.token)
            if result.returncode == 0:
                self.notify(f"✅ Telegram bot restarted successfully.\n{status[:1800]}")
            else:
                self.notify(f"❌ Telegram bot restarted, but systemctl status failed.\n{status[:1800]}")
        except Exception as error:
            LOG.exception("Could not report Telegram bot service status")
            detail = self._redact(str(error), self.config.token)[:800]
            self.notify(f"❌ Telegram bot restarted, but its status check failed.\n{detail}")
        finally:
            marker.unlink(missing_ok=True)


def main() -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
        stream=sys.stdout,
    )
    try:
        config = BotConfig.load()
        bot = TelegramUpdateBot(config, TelegramApi(config.token))
        if sys.argv[1:] == ["--check-webhook"]:
            bot.verify_polling_available()
            print("No Telegram webhook is configured; long polling is available.")
            return 0
        if sys.argv[1:]:
            print("Usage: python3 scripts/telegram-update-bot.py [--check-webhook]", file=sys.stderr)
            return 2
        bot.run_forever()
    except KeyboardInterrupt:
        return 0
    except Exception as error:
        LOG.error("Telegram update bot stopped: %s", error)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
