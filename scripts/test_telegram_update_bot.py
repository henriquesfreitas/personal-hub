from __future__ import annotations

import json
import os
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
import sys
import uuid
import importlib.util
from pathlib import Path
from typing import Any
from unittest import mock

BOT_PATH = Path(__file__).with_name("telegram-update-bot.py")
BOT_SPEC = importlib.util.spec_from_file_location("telegram_update_bot", BOT_PATH)
assert BOT_SPEC is not None and BOT_SPEC.loader is not None
BOT_MODULE = importlib.util.module_from_spec(BOT_SPEC)
sys.modules[BOT_SPEC.name] = BOT_MODULE
BOT_SPEC.loader.exec_module(BOT_MODULE)
BotConfig = BOT_MODULE.BotConfig
GitMonitor = BOT_MODULE.GitMonitor
TelegramUpdateBot = BOT_MODULE.TelegramUpdateBot


FAKE_UPDATE_PROCESS = """
import os
import sys
import time

failure, mode = sys.argv[1], sys.argv[2]
if mode == "test":
    steps = ["test_build", "test_run"]
elif mode == "pull":
    steps = ["pull"]
elif mode == "restart":
    steps = ["restart"]
elif mode == "auto":
    scenario = os.environ.get("TEST_AUTO_SCENARIO", "client")
    target_sha = os.environ.get("TEST_AUTO_TARGET_SHA", "b" * 40)
    from_sha = os.environ.get("AUTO_DEPLOY_FROM_SHA", "")
    record_file = os.environ.get("TEST_RECORD_FILE")
    if record_file:
        with open(record_file, "a", encoding="utf-8") as handle:
            handle.write(f"auto:from={from_sha}:target={target_sha}\\n")
    print("BOT_STEP:pull", flush=True)
    time.sleep(0.05)
    if failure == "pull":
        print("synthetic failure during pull", flush=True)
        raise SystemExit(7)
    print(f"BOT_TARGET_SHA:{target_sha}", flush=True)
    if scenario == "none":
        print("BOT_PLAN:none", flush=True)
        print("BOT_NEEDS_TESTS:0", flush=True)
        print("BOT_RESTART_BOT:0", flush=True)
        print(f"BOT_DEPLOYED_SHA:{target_sha}", flush=True)
        raise SystemExit(0)
    if scenario == "bot_restart":
        print("BOT_PLAN:build server, restart server, run tests after deploy, restart Telegram bot", flush=True)
        print("BOT_NEEDS_TESTS:1", flush=True)
        print("BOT_RESTART_BOT:1", flush=True)
        steps = ["build_server", "start"]
    elif scenario == "migrate":
        print("BOT_PLAN:build server, apply Prisma migrations, restart server, run tests after deploy", flush=True)
        print("BOT_NEEDS_TESTS:1", flush=True)
        print("BOT_RESTART_BOT:0", flush=True)
        steps = ["build_server", "migrate", "start"]
    elif scenario == "prebuilt_both":
        print("BOT_PLAN:pull server & client, restart server & client", flush=True)
        print("BOT_NEEDS_TESTS:0", flush=True)
        print("BOT_RESTART_BOT:0", flush=True)
        steps = ["pull_both", "start"]
    else:
        print("BOT_PLAN:build client, restart client, run tests after deploy", flush=True)
        print("BOT_NEEDS_TESTS:1", flush=True)
        print("BOT_RESTART_BOT:0", flush=True)
        steps = ["build_client", "start"]
    for step in steps:
        print(f"BOT_STEP:{step}", flush=True)
        time.sleep(0.05)
        if failure == step:
            print(f"synthetic failure during {step}", flush=True)
            raise SystemExit(7)
    print(f"BOT_DEPLOYED_SHA:{target_sha}", flush=True)
    print("synthetic auto update complete", flush=True)
    raise SystemExit(0)
else:
    steps = ["pull", "build"] + (["migrate"] if mode == "both-migrate" else []) + ["start"]
for step in steps:
    print(f"BOT_STEP:{step}", flush=True)
    if step == "pull":
        time.sleep(0.15)
    if failure == step:
        print(f"synthetic failure during {step}", flush=True)
        raise SystemExit(7)
print("synthetic update complete", flush=True)
"""


FAKE_PRICE_PROCESS = """
import sys

mode = sys.argv[1]
if mode == "fail":
    print("synthetic price failure", file=sys.stderr)
    raise SystemExit(9)
if mode == "empty":
    raise SystemExit(0)
print("Finance Manager — price target alert (15/11/2026 11:00 Brasília time)")
print("PETR4: price now R$ 40,00")
print("Sell target reached: R$ 38,00")
"""


FAKE_CONCURSOS_PROCESS = """
import sys

mode = sys.argv[1]
if mode == "fail":
    print("synthetic concursos failure", file=sys.stderr)
    raise SystemExit(5)
print("📋 Finance Manager — Concursos TI (SC / Remoto / Nacional)")
print("🟢 Abertos (1):")
print("• [ABERTO] Prefeitura de Tubarão - SC — Analista de TI")
"""


FAKE_PROMOS_PROCESS = """
import sys

mode = sys.argv[1]
if mode == "fail":
    print("synthetic promos failure", file=sys.stderr)
    raise SystemExit(6)
print("Finance Manager — promotions status (13/12/2026 09:15 Brasília time)")
print("Target reached (1/1):")
print("• Kindle Paperwhite [Amazon BR]")
"""


FAKE_EVENTS_PROCESS = """
import sys

mode = sys.argv[1]
if mode == "fail":
    print("synthetic events failure", file=sys.stderr)
    raise SystemExit(8)
print("📋 Finance Manager — Eventos Corporativos Pendentes")
print("🔔 Pendentes (1):")
print("• ITUB3 [Desdobramento] (15/12/2026): Desdobramento 2:1")
"""


FAKE_STREAMING_PROCESS = """
import sys

mode = sys.argv[1]
if mode == "fail":
    print("synthetic streaming failure", file=sys.stderr)
    raise SystemExit(10)
print("🎬 Finance Manager — Streaming Catalog (HBO Max & Globoplay IMDb ≥ 7.0)")
print("Catálogo 7+: 12 título(s) (10 não visto(s))")
"""


class FakeTelegramApi:
    def __init__(self) -> None:
        self.messages: list[str] = []
        self.message_lock = threading.Lock()
        self.message_event = threading.Event()
        self.updates: list[dict[str, Any]] = []
        self.poll_offsets: list[int] = []
        self.get_updates_calls = 0
        self.webhook_url = ""
        self.stop_polling = False

    def send_message(self, chat_id: int, text: str) -> None:
        with self.message_lock:
            self.messages.append(text)
            self.message_event.set()

    def get_me(self) -> dict[str, Any]:
        return {"username": "finance_manager_bot"}

    def get_webhook_info(self) -> dict[str, Any]:
        return {"url": self.webhook_url}

    def get_updates(self, offset: int, timeout: int) -> list[dict[str, Any]]:
        self.get_updates_calls += 1
        self.poll_offsets.append(offset)
        if self.stop_polling:
            raise KeyboardInterrupt
        updates, self.updates = self.updates, []
        return updates


class FakeGitMonitor:
    def __init__(self, head_sha: str, remote_sha: str | None = None) -> None:
        self.head_sha = head_sha
        self.remote_sha = remote_sha if remote_sha is not None else head_sha
        self.fetch_sequence: list[str | None] = []
        self.summaries: list[str] = ["bbbbbbb feat: update ui"]
        self.ci_state: tuple[str, str] = ("success", "")
        self.ci_sequence: list[tuple[str, str]] = []

    def current_head(self) -> str | None:
        return self.head_sha

    def fetch_remote_master(self) -> str | None:
        if self.fetch_sequence:
            return self.fetch_sequence.pop(0)
        return self.remote_sha

    def commit_summaries(self, base_sha: str | None, target_sha: str | None, limit: int = 5) -> list[str]:
        return list(self.summaries[:limit])

    def ci_status(self, sha: str) -> tuple[str, str]:
        if self.ci_sequence:
            return self.ci_sequence.pop(0)
        return self.ci_state


SHA_A = "a" * 40
SHA_B = "b" * 40
SHA_C = "c" * 40


class TelegramUpdateBotTests(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(__file__).resolve().parent
        self.temp_dir = tempfile.TemporaryDirectory()
        self.state_dir = Path(self.temp_dir.name)
        self.offset_path = self.state_dir / "update-offset"
        self.api = FakeTelegramApi()
        self.git_monitor = FakeGitMonitor(head_sha=SHA_A, remote_sha=SHA_A)
        self.config = BotConfig(
            token="test-token-secret",
            chat_id=123456,
            allowed_user_id=123456,
            project_dir=self.root,
            update_script=self.root / "scripts" / "update-prod.sh",
            offset_path=self.offset_path,
            auto_deploy_run_tests=True,
        )
        self.bot = self.make_bot()

    def tearDown(self) -> None:
        self.bot._stop_event.set()
        self.bot._poll_wakeup.set()
        for key in ("TEST_AUTO_SCENARIO", "TEST_AUTO_TARGET_SHA", "TEST_RECORD_FILE"):
            os.environ.pop(key, None)
        self.temp_dir.cleanup()

    def make_bot(
        self,
        failure: str = "none",
        price_mode: str = "ok",
        concursos_mode: str = "ok",
        promos_mode: str = "ok",
        events_mode: str = "ok",
        streaming_mode: str = "ok",
        git_monitor: FakeGitMonitor | None = None,
        restart_command_prefix: list[str] | None = None,
    ) -> TelegramUpdateBot:
        return TelegramUpdateBot(
            self.config,
            self.api,
            command_prefix=[
                sys.executable,
                "-u",
                "-c",
                FAKE_UPDATE_PROCESS,
                failure,
            ],
            price_command_prefix=[
                sys.executable,
                "-u",
                "-c",
                FAKE_PRICE_PROCESS,
                price_mode,
            ],
            concursos_command_prefix=[
                sys.executable,
                "-u",
                "-c",
                FAKE_CONCURSOS_PROCESS,
                concursos_mode,
            ],
            promos_command_prefix=[
                sys.executable,
                "-u",
                "-c",
                FAKE_PROMOS_PROCESS,
                promos_mode,
            ],
            events_command_prefix=[
                sys.executable,
                "-u",
                "-c",
                FAKE_EVENTS_PROCESS,
                events_mode,
            ],
            streaming_command_prefix=[
                sys.executable,
                "-u",
                "-c",
                FAKE_STREAMING_PROCESS,
                streaming_mode,
            ],
            git_monitor=git_monitor if git_monitor is not None else self.git_monitor,
            restart_command_prefix=restart_command_prefix
            or [sys.executable, "-c", "import sys; sys.exit(0)"],
        )

    def message(self, text: str, *, sender: int = 123456, chat: int = 123456, chat_type: str = "private") -> dict[str, Any]:
        return {
            "text": text,
            "chat": {"id": chat, "type": chat_type},
            "from": {"id": sender, "is_bot": False},
        }

    def wait_for_idle(self, timeout: float = 5) -> None:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self.bot._state_lock:
                if not self.bot._busy:
                    return
            time.sleep(0.01)
        self.fail("update worker did not finish")

    def message_snapshot(self) -> list[str]:
        with self.api.message_lock:
            return list(self.api.messages)

    def send_authorized_update(self, mode: str) -> None:
        self.bot.handle_message(self.message(f"/update {mode}"))
        self.wait_for_idle()

    def test_unauthorized_sender_chat_and_group_are_ignored(self) -> None:
        self.bot.handle_message(self.message("/update both", sender=999))
        self.bot.handle_message(self.message("/update both", chat=999))
        self.bot.handle_message(self.message("/update both", chat_type="group"))
        self.assertEqual(self.message_snapshot(), [])

    def test_help_and_invalid_modes_are_reported_without_running_script(self) -> None:
        self.bot.handle_message(self.message("/help"))
        self.bot.handle_message(self.message("/update"))
        self.bot.handle_message(self.message("/update arbitrary-shell-text"))
        messages = self.message_snapshot()
        self.assertEqual(len(messages), 3)
        self.assertTrue(all("/update pull" in message for message in messages))
        self.assertIn("/show events", messages[0])
        self.assertIn("/show streaming", messages[0])

    def test_pull_mode_reports_pull_only_and_success(self) -> None:
        self.bot.handle_message(self.message("/update pull"))
        self.wait_for_idle()
        messages = self.message_snapshot()
        self.assertTrue(any("Git pull accepted" in message for message in messages))
        self.assertTrue(any("Git pull: Pulling latest code" in message for message in messages))
        self.assertTrue(any("Git pull finished successfully" in message for message in messages))
        self.assertFalse(any("Building" in message or "Starting" in message for message in messages))

    def test_pull_mode_failure_reports_pull_step(self) -> None:
        self.bot = self.make_bot(failure="pull")
        self.bot.handle_message(self.message("/update pull"))
        self.wait_for_idle()
        failure = next(message for message in self.message_snapshot() if "failed during" in message)
        self.assertIn("Git pull failed during Pulling latest code", failure)
        self.assertIn("synthetic failure during pull", failure)

    def test_test_mode_reports_build_run_and_success(self) -> None:
        self.bot.handle_message(self.message("/update test"))
        self.wait_for_idle()
        messages = self.message_snapshot()
        self.assertTrue(any("Production test run accepted" in message for message in messages))
        self.assertTrue(any("Building the isolated production test image" in message for message in messages))
        self.assertTrue(any("Running the production test suite" in message for message in messages))
        self.assertTrue(any("Production tests passed" in message for message in messages))

    def test_test_mode_failures_report_the_failed_phase(self) -> None:
        for step, expected_label in (
            ("test_build", "Building the isolated production test image"),
            ("test_run", "Running the production test suite"),
        ):
            with self.subTest(step=step):
                self.api.messages.clear()
                self.bot = self.make_bot(failure=step)
                self.bot.handle_message(self.message("/update test"))
                self.wait_for_idle()
                failure = next(message for message in self.message_snapshot() if "failed during" in message)
                self.assertIn(f"Production tests failed during {expected_label}", failure)
                self.assertIn(f"synthetic failure during {step}", failure)

    def test_show_price_sends_the_target_report(self) -> None:
        self.bot.handle_message(self.message("/show price"))
        self.wait_for_idle()
        messages = self.message_snapshot()
        self.assertTrue(any("Checking current prices" in message for message in messages))
        report = next(message for message in messages if "price target alert" in message)
        self.assertIn("PETR4: price now R$ 40,00", report)
        self.assertIn("Sell target reached: R$ 38,00", report)

    def test_show_price_reports_when_no_target_is_reached(self) -> None:
        self.bot = self.make_bot(price_mode="empty")
        self.bot.handle_message(self.message("/show price"))
        self.wait_for_idle()
        self.assertTrue(any("No price target data was returned" in message for message in self.message_snapshot()))

    def test_show_price_failure_includes_output_tail(self) -> None:
        self.bot = self.make_bot(price_mode="fail")
        self.bot.handle_message(self.message("/show price"))
        self.wait_for_idle()
        failure = next(message for message in self.message_snapshot() if "Price target check failed" in message)
        self.assertIn("exit code 9", failure)
        self.assertIn("synthetic price failure", failure)

    def test_show_price_rejects_unknown_arguments(self) -> None:
        self.bot.handle_message(self.message("/show"))
        self.bot.handle_message(self.message("/show balance"))
        self.assertEqual(
            self.message_snapshot(),
            [
                "Usage: /show <price|concursos|promos|events|streaming>",
                "Usage: /show <price|concursos|promos|events|streaming>",
            ],
        )

    def test_show_concursos_returns_report(self) -> None:
        self.bot.handle_message(self.message("/show concursos"))
        self.wait_for_idle()
        messages = self.message_snapshot()
        self.assertTrue(any("Loading active IT concursos" in message for message in messages))
        self.assertTrue(any("Prefeitura de Tubarão" in message for message in messages))

    def test_show_concursos_failure_includes_output_tail(self) -> None:
        self.bot = self.make_bot(concursos_mode="fail")
        self.bot.handle_message(self.message("/show concursos"))
        self.wait_for_idle()
        failure = next(message for message in self.message_snapshot() if "Concursos report failed" in message)
        self.assertIn("exit code 5", failure)
        self.assertIn("synthetic concursos failure", failure)

    def test_show_promos_returns_report(self) -> None:
        self.bot.handle_message(self.message("/show promos"))
        self.wait_for_idle()
        messages = self.message_snapshot()
        self.assertTrue(any("Loading promotion price alerts" in message for message in messages))
        self.assertTrue(any("Kindle Paperwhite" in message for message in messages))

    def test_show_promos_failure_includes_output_tail(self) -> None:
        self.bot = self.make_bot(promos_mode="fail")
        self.bot.handle_message(self.message("/show promos"))
        self.wait_for_idle()
        failure = next(message for message in self.message_snapshot() if "Promotions report failed" in message)
        self.assertIn("exit code 6", failure)
        self.assertIn("synthetic promos failure", failure)

    def test_show_events_returns_report(self) -> None:
        self.bot.handle_message(self.message("/show events"))
        self.wait_for_idle()
        messages = self.message_snapshot()
        self.assertTrue(any("Loading pending corporate events" in message for message in messages))
        self.assertTrue(any("ITUB3 [Desdobramento]" in message for message in messages))

    def test_show_events_failure_includes_output_tail(self) -> None:
        self.bot = self.make_bot(events_mode="fail")
        self.bot.handle_message(self.message("/show events"))
        self.wait_for_idle()
        failure = next(message for message in self.message_snapshot() if "Corporate events report failed" in message)
        self.assertIn("exit code 8", failure)
        self.assertIn("synthetic events failure", failure)

    def test_show_streaming_returns_report(self) -> None:
        self.bot.handle_message(self.message("/show streaming"))
        self.wait_for_idle()
        messages = self.message_snapshot()
        self.assertTrue(any("Loading streaming catalog" in message for message in messages))
        self.assertTrue(any("Catálogo 7+: 12 título(s)" in message for message in messages))

    def test_show_streaming_failure_includes_output_tail(self) -> None:
        self.bot = self.make_bot(streaming_mode="fail")
        self.bot.handle_message(self.message("/show streaming"))
        self.wait_for_idle()
        failure = next(message for message in self.message_snapshot() if "Streaming report failed" in message)
        self.assertIn("exit code 10", failure)
        self.assertIn("synthetic streaming failure", failure)

    def test_show_price_is_refused_while_an_update_runs(self) -> None:
        self.bot.handle_message(self.message("/update frontend"))
        self.assertTrue(self.api.message_event.wait(2))
        self.bot.handle_message(self.message("/show price"))
        self.wait_for_idle()
        self.assertTrue(any("already running" in message for message in self.message_snapshot()))

    def test_show_price_is_ignored_for_unauthorized_senders(self) -> None:
        self.bot.handle_message(self.message("/show price", sender=999))
        self.assertEqual(self.message_snapshot(), [])

    def test_commands_for_another_bot_are_ignored(self) -> None:
        self.bot.bot_username = "finance_manager_bot"
        self.bot.handle_message(self.message("/update@another_bot both"))
        self.assertEqual(self.message_snapshot(), [])

    def test_command_addressed_to_this_bot_is_accepted(self) -> None:
        self.bot.bot_username = "finance_manager_bot"
        self.bot.handle_message(self.message("/update@finance_manager_bot frontend"))
        self.wait_for_idle()
        self.assertTrue(any("Update frontend finished successfully" in message for message in self.message_snapshot()))

    def test_all_modes_report_each_step_and_success(self) -> None:
        expected_steps = {
            "frontend": ["pull", "build", "start"],
            "backend": ["pull", "build", "start"],
            "both": ["pull", "build", "start"],
            "both-migrate": ["pull", "build", "migrate", "start"],
        }
        for mode, steps in expected_steps.items():
            with self.subTest(mode=mode):
                self.api.messages.clear()
                self.bot = self.make_bot()
                self.send_authorized_update(mode)
                messages = self.message_snapshot()
                self.assertTrue(any(f"Update {mode} accepted" in message for message in messages))
                for step in steps:
                    expected_label = "migration" if step == "migrate" else step
                    self.assertTrue(
                        any(f"Update {mode}:" in message and expected_label in message.lower() for message in messages),
                        f"missing {step} progress update for {mode}: {messages}",
                    )
                self.assertTrue(any(f"Update {mode} finished successfully" in message for message in messages))

    def test_failure_at_each_deployment_step_names_step_and_output_tail(self) -> None:
        for step in ("pull", "build", "migrate", "start"):
            with self.subTest(step=step):
                self.api.messages.clear()
                self.bot = self.make_bot(failure=step)
                self.send_authorized_update("both-migrate")
                failure = next(message for message in self.message_snapshot() if "failed during" in message)
                expected_label = "migration" if step == "migrate" else step
                self.assertIn(expected_label, failure.lower())
                self.assertIn(f"synthetic failure during {step}", failure)

    def test_running_update_rejects_second_command(self) -> None:
        self.bot.handle_message(self.message("/update frontend"))
        self.assertTrue(self.api.message_event.wait(2))
        self.bot.handle_message(self.message("/update backend"))
        self.wait_for_idle()
        self.assertTrue(any("already running" in message for message in self.message_snapshot()))
        self.assertFalse(any("Update backend accepted" in message for message in self.message_snapshot()))

    def test_initial_offset_discards_pending_updates_and_is_saved(self) -> None:
        self.api.updates = [{"update_id": 42}, {"update_id": 45}]
        offset = self.bot.initialize_offset()
        self.assertEqual(offset, 46)
        self.assertEqual(self.offset_path.read_text(encoding="ascii").strip(), "46")
        self.assertEqual(self.api.poll_offsets, [-1])

        restarted = self.make_bot()
        self.assertEqual(restarted.initialize_offset(), 46)
        self.assertEqual(self.api.get_updates_calls, 1)

    def test_polling_reuses_saved_offset_after_restart(self) -> None:
        self.bot._save_offset(77)
        self.api.stop_polling = True
        self.bot.api.get_me()
        with self.assertRaises(KeyboardInterrupt):
            self.bot.run_forever()
        self.assertEqual(self.api.poll_offsets, [77])

    def test_existing_webhook_blocks_polling(self) -> None:
        self.api.webhook_url = "https://example.invalid/telegram-hook"
        with self.assertRaisesRegex(RuntimeError, "webhook configured"):
            self.bot.verify_polling_available()

    def test_bot_config_loads_auto_deploy_defaults_and_overrides(self) -> None:
        env_dir = self.state_dir / "config-test"
        env_dir.mkdir()
        env_file = env_dir / ".env"
        env_file.write_text(
            "TELEGRAM_BOT_TOKEN=tok\nTELEGRAM_CHAT_ID=1\nTELEGRAM_ALLOWED_USER_ID=2\n",
            encoding="utf-8",
        )
        loaded = BotConfig.load(env_dir)
        self.assertTrue(loaded.auto_deploy_enabled)
        self.assertEqual(loaded.auto_deploy_poll_seconds, 60)
        self.assertFalse(loaded.auto_deploy_run_tests)
        self.assertTrue(loaded.auto_deploy_require_ci)

        env_file.write_text(
            "TELEGRAM_BOT_TOKEN=tok\nTELEGRAM_CHAT_ID=1\nTELEGRAM_ALLOWED_USER_ID=2\n"
            "AUTO_DEPLOY_ENABLED=false\nAUTO_DEPLOY_POLL_SECONDS=30\nAUTO_DEPLOY_RUN_TESTS=true\n"
            "AUTO_DEPLOY_REQUIRE_CI=false\n",
            encoding="utf-8",
        )
        loaded = BotConfig.load(env_dir)
        self.assertFalse(loaded.auto_deploy_enabled)
        self.assertEqual(loaded.auto_deploy_poll_seconds, 30)
        self.assertTrue(loaded.auto_deploy_run_tests)
        self.assertFalse(loaded.auto_deploy_require_ci)

        env_file.write_text(
            "TELEGRAM_BOT_TOKEN=tok\nTELEGRAM_CHAT_ID=1\nTELEGRAM_ALLOWED_USER_ID=2\n"
            "AUTO_DEPLOY_POLL_SECONDS=5\n",
            encoding="utf-8",
        )
        with self.assertRaisesRegex(ValueError, "at least 10"):
            BotConfig.load(env_dir)

    def test_auto_deploy_poll_builds_and_runs_tests_after_deploy(self) -> None:
        os.environ["TEST_AUTO_SCENARIO"] = "client"
        os.environ["TEST_AUTO_TARGET_SHA"] = SHA_B
        self.git_monitor.remote_sha = SHA_B

        started = self.bot.poll_git_once()
        self.assertTrue(started)
        self.wait_for_idle()

        messages = self.message_snapshot()
        self.assertTrue(any("New commit(s) detected on origin/master" in m for m in messages))
        self.assertTrue(any("Auto-deploy plan: build client" in m for m in messages))
        self.assertTrue(any("Auto-deploy: Building client image." in m for m in messages))
        deploy_done_idx = next(i for i, m in enumerate(messages) if "Auto-deploy finished successfully" in m)
        test_build_idx = next(i for i, m in enumerate(messages) if "Post-deploy tests: Building" in m)
        test_pass_idx = next(i for i, m in enumerate(messages) if "Post-deploy tests passed" in m)
        self.assertLess(deploy_done_idx, test_build_idx)
        self.assertLess(test_build_idx, test_pass_idx)

        state = json.loads(self.config.deploy_state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["last_deployed_sha"], SHA_B)
        self.assertEqual(state["last_attempted_sha"], SHA_B)

        # Polling again with the same remote commit does not redeploy.
        self.assertFalse(self.bot.poll_git_once())

    def test_auto_deploy_skips_vps_tests_when_offloaded_to_ci(self) -> None:
        self.config = BotConfig(
            token="test-token-secret",
            chat_id=123456,
            allowed_user_id=123456,
            project_dir=self.root,
            update_script=self.root / "scripts" / "update-prod.sh",
            offset_path=self.offset_path,
            auto_deploy_run_tests=False,
        )
        self.bot = self.make_bot()
        os.environ["TEST_AUTO_SCENARIO"] = "client"
        os.environ["TEST_AUTO_TARGET_SHA"] = SHA_B
        self.git_monitor.remote_sha = SHA_B

        self.assertTrue(self.bot.poll_git_once())
        self.wait_for_idle()

        messages = self.message_snapshot()
        self.assertTrue(any("Auto-deploy finished successfully" in m for m in messages))
        self.assertFalse(any("Post-deploy tests" in m for m in messages))

    def test_auto_deploy_skips_rebuild_and_tests_for_noop_plan(self) -> None:
        os.environ["TEST_AUTO_SCENARIO"] = "none"
        os.environ["TEST_AUTO_TARGET_SHA"] = SHA_B
        self.git_monitor.remote_sha = SHA_B

        self.assertTrue(self.bot.poll_git_once())
        self.wait_for_idle()

        messages = self.message_snapshot()
        self.assertTrue(any("no container rebuild, migration, or tests needed" in m for m in messages))
        self.assertFalse(any("Post-deploy tests" in m for m in messages))

    def test_failed_auto_deploy_is_not_retried_until_new_commit_arrives(self) -> None:
        record_file = self.state_dir / "record.txt"
        os.environ["TEST_RECORD_FILE"] = str(record_file)
        os.environ["TEST_AUTO_SCENARIO"] = "migrate"
        os.environ["TEST_AUTO_TARGET_SHA"] = SHA_B
        self.git_monitor.remote_sha = SHA_B

        self.bot = self.make_bot(failure="build_server")
        self.assertTrue(self.bot.poll_git_once())
        self.wait_for_idle()

        messages = self.message_snapshot()
        self.assertTrue(any("Auto-deploy failed during Building server image" in m for m in messages))
        state = json.loads(self.config.deploy_state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["last_deployed_sha"], SHA_A)
        self.assertEqual(state["last_attempted_sha"], SHA_B)

        # Same broken commit is skipped on the next poll cycle.
        self.assertFalse(self.bot.poll_git_once())

        # New fix commit diffs from last_deployed_sha (SHA_A), preserving SHA_B's migration.
        os.environ["TEST_AUTO_TARGET_SHA"] = SHA_C
        self.git_monitor.remote_sha = SHA_C
        self.bot = self.make_bot(failure="none")
        self.assertTrue(self.bot.poll_git_once())
        self.wait_for_idle()

        recorded = record_file.read_text(encoding="utf-8").splitlines()
        self.assertEqual(recorded[-1], f"auto:from={SHA_A}:target={SHA_C}")
        state = json.loads(self.config.deploy_state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["last_deployed_sha"], SHA_C)
        self.assertEqual(state["last_attempted_sha"], SHA_C)

    def test_push_during_deploy_defers_tests_and_triggers_follow_up_deploy(self) -> None:
        os.environ["TEST_AUTO_SCENARIO"] = "client"
        os.environ["TEST_AUTO_TARGET_SHA"] = SHA_B
        # First fetch sees SHA_B; post-deploy fetch sees SHA_C arrived during build;
        # follow-up poll sees SHA_C; post-deploy fetch after SHA_C stays SHA_C.
        self.git_monitor.fetch_sequence = [SHA_B, SHA_C, SHA_C, SHA_C]

        self.assertTrue(self.bot.poll_git_once())
        self.wait_for_idle()

        messages = self.message_snapshot()
        self.assertTrue(any("Newer commit(s) arrived during deploy" in m for m in messages))
        self.assertFalse(any("Post-deploy tests" in m for m in messages))
        self.assertTrue(self.bot._poll_wakeup.is_set())

        # Follow-up poll immediately deploys SHA_C and runs tests on it.
        os.environ["TEST_AUTO_TARGET_SHA"] = SHA_C
        self.assertTrue(self.bot.poll_git_once())
        self.wait_for_idle()

        messages = self.message_snapshot()
        self.assertTrue(any("Post-deploy tests passed" in m for m in messages))
        state = json.loads(self.config.deploy_state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["last_deployed_sha"], SHA_C)

    def test_post_deploy_test_failure_keeps_deployed_sha_advanced(self) -> None:
        os.environ["TEST_AUTO_SCENARIO"] = "client"
        os.environ["TEST_AUTO_TARGET_SHA"] = SHA_B
        self.git_monitor.remote_sha = SHA_B

        self.bot = self.make_bot(failure="test_run")
        self.assertTrue(self.bot.poll_git_once())
        self.wait_for_idle()

        messages = self.message_snapshot()
        self.assertTrue(any("Auto-deploy finished successfully" in m for m in messages))
        self.assertTrue(any("Post-deploy tests failed during Running the production test suite" in m for m in messages))
        state = json.loads(self.config.deploy_state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["last_deployed_sha"], SHA_B)
        self.assertFalse(self.bot.poll_git_once())

    def test_auto_deploy_restarts_bot_after_post_deploy_tests(self) -> None:
        os.environ["TEST_AUTO_SCENARIO"] = "bot_restart"
        os.environ["TEST_AUTO_TARGET_SHA"] = SHA_B
        self.git_monitor.remote_sha = SHA_B

        restart_flag = self.state_dir / "restarted.txt"
        self.bot = self.make_bot(
            restart_command_prefix=[
                sys.executable,
                "-c",
                f"from pathlib import Path; Path({str(restart_flag)!r}).write_text('ok', encoding='ascii')",
            ]
        )
        self.assertTrue(self.bot.poll_git_once())

        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and not restart_flag.exists():
            time.sleep(0.02)
        self.assertTrue(restart_flag.exists())
        self.assertTrue((self.state_dir / "restart-requested").exists())
        messages = self.message_snapshot()
        test_pass_idx = next(i for i, m in enumerate(messages) if "Post-deploy tests passed" in m)
        restart_idx = next(i for i, m in enumerate(messages) if "Restarting the bot service now" in m)
        self.assertLess(test_pass_idx, restart_idx)

    def test_redact_masks_urls_bearer_tokens_and_api_keys(self) -> None:
        raw = (
            "DATABASE_URL=postgresql://finance:SuperSecret123@postgres:5432/finance_manager "
            "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig "
            "https://api.telegram.org/bot123456789:AAHxyz_SecretToken12345/sendMessage "
            "RESEND=re_abc1234567890 GEMINI=AIzaSyA1234567890abcdefghijk "
            "password=my-pass token=test-token-secret"
        )
        redacted = TelegramUpdateBot._redact(raw, "test-token-secret")
        self.assertNotIn("SuperSecret123", redacted)
        self.assertIn("postgresql://finance:[redacted]@postgres:5432/finance_manager", redacted)
        self.assertNotIn("eyJhbGciOiJIUzI1NiJ9", redacted)
        self.assertIn("Bearer [redacted]", redacted)
        self.assertNotIn("AAHxyz_SecretToken12345", redacted)
        self.assertIn("bot[redacted]", redacted)
        self.assertNotIn("re_abc1234567890", redacted)
        self.assertNotIn("AIzaSyA1234567890abcdefghijk", redacted)
        self.assertNotIn("my-pass", redacted)
        self.assertNotIn("test-token-secret", redacted)

    def test_manual_update_auto_retries_previously_failed_commit(self) -> None:
        os.environ["TEST_AUTO_SCENARIO"] = "client"
        os.environ["TEST_AUTO_TARGET_SHA"] = SHA_B
        self.git_monitor.remote_sha = SHA_B

        self.bot._save_deploy_state({"last_deployed_sha": SHA_A, "last_attempted_sha": SHA_B})
        self.assertFalse(self.bot.poll_git_once())

        self.bot.handle_message(self.message("/update auto"))
        self.wait_for_idle()

        messages = self.message_snapshot()
        self.assertTrue(any("Smart auto-deploy accepted" in m for m in messages))
        self.assertTrue(any("Auto-deploy finished successfully" in m for m in messages))
        state = json.loads(self.config.deploy_state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["last_deployed_sha"], SHA_B)


    def test_auto_deploy_reports_prebuilt_image_pull_step(self) -> None:
        os.environ["TEST_AUTO_SCENARIO"] = "prebuilt_both"
        os.environ["TEST_AUTO_TARGET_SHA"] = SHA_B
        self.git_monitor.remote_sha = SHA_B

        self.bot.handle_message(self.message("/update auto"))
        self.wait_for_idle()

        messages = self.message_snapshot()
        self.assertTrue(any("Pulling prebuilt server and client images" in m for m in messages))
        self.assertTrue(any("Auto-deploy finished successfully" in m for m in messages))
        self.assertEqual(
            self.bot._step_label("both", "pull_images"),
            "Pulling prebuilt server and client image(s)",
        )

    def test_auto_deploy_waits_for_ci_success_before_deploying(self) -> None:
        os.environ["TEST_AUTO_SCENARIO"] = "client"
        os.environ["TEST_AUTO_TARGET_SHA"] = SHA_B
        self.git_monitor.remote_sha = SHA_B
        self.git_monitor.ci_sequence = [
            ("none", ""),
            ("running", "https://github.com/example/repo/actions/runs/1"),
            ("success", "https://github.com/example/repo/actions/runs/1"),
        ]

        # Still pending/running -> defer without deploying or recording as attempted
        self.assertFalse(self.bot.poll_git_once())
        self.assertFalse(self.bot.poll_git_once())
        state = json.loads(self.config.deploy_state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["last_deployed_sha"], SHA_A)
        self.assertEqual(state["last_attempted_sha"], SHA_A)

        # Once CI succeeds -> auto-deploy starts and finishes
        self.assertTrue(self.bot.poll_git_once())
        self.wait_for_idle()
        state = json.loads(self.config.deploy_state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["last_deployed_sha"], SHA_B)

    def test_auto_deploy_skips_and_alerts_when_ci_fails(self) -> None:
        os.environ["TEST_AUTO_SCENARIO"] = "client"
        os.environ["TEST_AUTO_TARGET_SHA"] = SHA_B
        self.git_monitor.remote_sha = SHA_B
        self.git_monitor.ci_state = ("failed", "https://github.com/example/repo/actions/runs/99")

        self.assertFalse(self.bot.poll_git_once())
        messages = self.message_snapshot()
        self.assertTrue(
            any("Auto-deploy skipped" in m and "GitHub Actions CI failed" in m for m in messages)
        )
        self.assertTrue(any("actions/runs/99" in m for m in messages))

        state = json.loads(self.config.deploy_state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["last_deployed_sha"], SHA_A)
        self.assertEqual(state["last_attempted_sha"], SHA_A)
        self.assertEqual(state["last_ci_failed_sha"], SHA_B)

        # Repeated poll does not spam the failure alert while CI remains failed
        self.api.messages.clear()
        self.assertFalse(self.bot.poll_git_once())
        self.assertEqual(self.message_snapshot(), [])

        # If the failed CI run is later rerun and succeeds, auto-deploy proceeds automatically
        self.git_monitor.ci_state = ("success", "https://github.com/example/repo/actions/runs/99")
        self.assertTrue(self.bot.poll_git_once())
        self.wait_for_idle()
        state = json.loads(self.config.deploy_state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["last_deployed_sha"], SHA_B)
        self.assertEqual(state["last_attempted_sha"], SHA_B)
        self.assertIsNone(state["last_ci_failed_sha"])

    def test_auto_deploy_bypasses_ci_gate_when_disabled(self) -> None:
        self.config = BotConfig(
            token="test-token-secret",
            chat_id=123456,
            allowed_user_id=123456,
            project_dir=self.root,
            update_script=self.root / "scripts" / "update-prod.sh",
            offset_path=self.offset_path,
            auto_deploy_run_tests=False,
            auto_deploy_require_ci=False,
        )
        self.bot = self.make_bot()
        os.environ["TEST_AUTO_SCENARIO"] = "client"
        os.environ["TEST_AUTO_TARGET_SHA"] = SHA_B
        self.git_monitor.remote_sha = SHA_B
        self.git_monitor.ci_state = ("failed", "https://github.com/example/repo/actions/runs/99")

        self.assertTrue(self.bot.poll_git_once())
        self.wait_for_idle()
        state = json.loads(self.config.deploy_state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["last_deployed_sha"], SHA_B)

    def test_git_monitor_github_repo_slug_parses_supported_remotes(self) -> None:
        monitor = GitMonitor(self.root)
        cases = [
            ("git@github.com:example-org/sample-repo.git", "example-org/sample-repo"),
            ("ssh://git@github.com/example-org/sample-repo.git", "example-org/sample-repo"),
            ("https://github.com/example-org/sample-repo.git", "example-org/sample-repo"),
            ("https://github.com/example-org/sample-repo/", "example-org/sample-repo"),
            ("https://gitlab.example.com/example-org/sample-repo.git", None),
        ]
        for remote_url, expected in cases:
            with self.subTest(remote_url=remote_url):
                completed = subprocess.CompletedProcess(
                    args=["git"], returncode=0, stdout=f"{remote_url}\n", stderr=""
                )
                with mock.patch.object(monitor, "_run_git", return_value=completed):
                    self.assertEqual(monitor.github_repo_slug(), expected)

    def test_git_monitor_ci_status_handles_states_and_errors(self) -> None:
        monitor = GitMonitor(self.root)

        class FakeResponse:
            def __init__(self, body: bytes) -> None:
                self._body = body

            def read(self, _limit: int = -1) -> bytes:
                return self._body

            def __enter__(self) -> "FakeResponse":
                return self

            def __exit__(self, *_args: Any) -> bool:
                return False

        cases: list[tuple[bytes, tuple[str, str]]] = [
            (
                json.dumps(
                    {"workflow_runs": [{"status": "completed", "conclusion": "success", "html_url": "https://example.com/1"}]}
                ).encode("utf-8"),
                ("success", "https://example.com/1"),
            ),
            (
                json.dumps(
                    {"workflow_runs": [{"status": "in_progress", "conclusion": None, "html_url": "https://example.com/2"}]}
                ).encode("utf-8"),
                ("running", "https://example.com/2"),
            ),
            (
                json.dumps(
                    {"workflow_runs": [{"status": "completed", "conclusion": "failure", "html_url": "https://example.com/3"}]}
                ).encode("utf-8"),
                ("failed", "https://example.com/3"),
            ),
            (
                json.dumps(
                    {"workflow_runs": [{"status": "completed", "conclusion": "cancelled", "html_url": "https://example.com/4"}]}
                ).encode("utf-8"),
                ("cancelled", "https://example.com/4"),
            ),
            (json.dumps({"workflow_runs": []}).encode("utf-8"), ("none", "")),
            (json.dumps(["unexpected-list"]).encode("utf-8"), ("unknown", "")),
        ]

        with mock.patch.object(monitor, "github_repo_slug", return_value="example-org/sample-repo"):
            for raw_body, expected in cases:
                with mock.patch.object(BOT_MODULE.urllib.request, "urlopen", return_value=FakeResponse(raw_body)):
                    self.assertEqual(monitor.ci_status(SHA_B), expected)

            with mock.patch.object(
                BOT_MODULE.urllib.request,
                "urlopen",
                side_effect=urllib.error.URLError("offline"),
            ):
                self.assertEqual(monitor.ci_status(SHA_B), ("unknown", ""))

        with mock.patch.object(monitor, "github_repo_slug", return_value=None):
            self.assertEqual(monitor.ci_status(SHA_B), ("not_github", ""))


if __name__ == "__main__":
    unittest.main()
