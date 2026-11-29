from __future__ import annotations

import io
import json
import signal
import subprocess
from types import SimpleNamespace

import httpx
import pytest

from infrastructure.providers.account import schwab_oauth_worker as worker
from infrastructure.providers.account.schwab_oauth import _LoginFlowError


def test_system_socks_fallback_is_child_only_and_bypasses_loopback(monkeypatch) -> None:
    environment = {"NO_PROXY": "existing.invalid", "OTHER": "preserved"}
    monkeypatch.setattr(worker.os, "environ", environment)
    monkeypatch.setattr(worker.sys, "platform", "darwin")
    monkeypatch.setattr(worker, "getproxies", lambda: {"socks": "127.0.0.1"})
    monkeypatch.setattr(
        worker.subprocess,
        "run",
        lambda *args, **kwargs: SimpleNamespace(
            returncode=0,
            stdout="SOCKSEnable : 1\nSOCKSProxy : 127.0.0.1\nSOCKSPort : 1080\n",
        ),
    )

    result = worker._login_environment()

    assert result["ALL_PROXY"] == result["all_proxy"] == "socks5h://127.0.0.1:1080"
    assert set(result["NO_PROXY"].split(",")) == {
        "existing.invalid",
        "127.0.0.1",
        "localhost",
        "::1",
    }
    assert result["no_proxy"] == result["NO_PROXY"]
    assert environment == {"NO_PROXY": "existing.invalid", "OTHER": "preserved"}


@pytest.mark.parametrize("system_port", ["0", "invalid"])
def test_invalid_system_proxy_does_not_silently_fall_back_to_direct(
    monkeypatch, system_port
) -> None:
    monkeypatch.setattr(worker.sys, "platform", "darwin")
    monkeypatch.setattr(worker, "getproxies", lambda: {})
    monkeypatch.setattr(
        worker.subprocess,
        "run",
        lambda *args, **kwargs: SimpleNamespace(
            returncode=0,
            stdout=f"SOCKSEnable : 1\nSOCKSProxy : localhost\nSOCKSPort : {system_port}\n",
        ),
    )
    with pytest.raises(_LoginFlowError, match="SCHWAB_OAUTH_PROXY_FAILED"):
        worker._login_environment()


@pytest.mark.parametrize("platform", ["darwin", "linux", "win32"])
def test_explicit_proxy_is_preserved(monkeypatch, platform: str) -> None:
    environment = {"HTTPS_PROXY": "http://configured.invalid:8080"}
    monkeypatch.setattr(worker.os, "environ", environment)
    monkeypatch.setattr(worker.sys, "platform", platform)
    monkeypatch.setattr(
        worker,
        "getproxies",
        lambda: {
            "https": "http://configured.invalid:8080",
            "socks": "127.0.0.1:1080",
        },
    )
    result = worker._login_environment()
    assert result["HTTPS_PROXY"] == environment["HTTPS_PROXY"]
    assert "ALL_PROXY" not in result


class _Process:
    pid = 12345
    returncode = 0

    def __init__(self, output: str | BaseException) -> None:
        self.output = output
        self.input = None
        self.waited = False

    def communicate(self, value: str, *, timeout: int):
        assert timeout == 330
        self.input = json.loads(value)
        if isinstance(self.output, BaseException):
            raise self.output
        return self.output, None

    def wait(self):
        self.waited = True


@pytest.mark.parametrize(
    ("output", "expected_code"),
    [
        ('{"succeeded":true}', None),
        (
            '{"succeeded":false,"failure_code":"SCHWAB_OAUTH_NETWORK_TIMEOUT"}',
            "SCHWAB_OAUTH_NETWORK_TIMEOUT",
        ),
        (
            '{"succeeded":false,"failure_code":"private-payload"}',
            "SCHWAB_OAUTH_BROWSER_FLOW_FAILED",
        ),
        ('{"succeeded":false,"failure_code":{}}', "SCHWAB_OAUTH_BROWSER_FLOW_FAILED"),
        ("private-malformed-output", "SCHWAB_OAUTH_BROWSER_FLOW_FAILED"),
        ("[]", "SCHWAB_OAUTH_BROWSER_FLOW_FAILED"),
    ],
)
def test_worker_protocol_keeps_credentials_off_argv_and_always_drains_group(
    monkeypatch,
    output: str,
    expected_code: str | None,
) -> None:
    process = _Process(output)
    calls = []
    killed = []
    monkeypatch.setattr(worker, "_login_environment", lambda: {"SCOPED_PROXY": "fixture"})
    monkeypatch.setattr(
        worker.subprocess, "Popen", lambda args, **kwargs: calls.append((args, kwargs)) or process
    )
    monkeypatch.setattr(worker.os, "killpg", lambda *args: killed.append(args))

    if expected_code:
        with pytest.raises(_LoginFlowError) as error:
            worker.run_login_flow("id", "private-secret", "https://127.0.0.1:8182", "token-path")
        assert error.value.code == expected_code
        assert "private-" not in str(error.value)
    else:
        worker.run_login_flow("id", "private-secret", "https://127.0.0.1:8182", "token-path")

    args, kwargs = calls[0]
    assert "private-secret" not in str(args) + str(kwargs)
    assert kwargs["stdin"] == subprocess.PIPE
    assert kwargs["stderr"] == subprocess.DEVNULL
    assert kwargs["start_new_session"] is True
    assert process.input["client_secret"] == "private-secret"
    assert killed == [(process.pid, signal.SIGKILL)]
    assert process.waited is True


def test_worker_timeout_still_kills_callback_group(monkeypatch) -> None:
    process = _Process(subprocess.TimeoutExpired("worker", 330))
    killed = []
    monkeypatch.setattr(worker, "_login_environment", lambda: {})
    monkeypatch.setattr(worker.subprocess, "Popen", lambda *args, **kwargs: process)
    monkeypatch.setattr(worker.os, "killpg", lambda *args: killed.append(args))
    with pytest.raises(subprocess.TimeoutExpired):
        worker.run_login_flow("id", "secret", "callback", "path")
    assert killed == [(process.pid, signal.SIGKILL)]
    assert process.waited is True


def test_worker_reports_only_closed_code_after_sdk_network_failure(monkeypatch, capsys) -> None:
    auth = pytest.importorskip("schwab.auth")
    value = {
        "client_id": "id",
        "client_secret": "private-secret",
        "redirect_uri": "callback",
        "token_path": "path",
        "options": {"interactive": False},
    }
    monkeypatch.setattr(worker.sys, "stdin", io.StringIO(json.dumps(value)))
    monkeypatch.setattr(worker.sys, "platform", "linux")
    monkeypatch.setattr(worker.signal, "signal", lambda *args: None)
    monkeypatch.setattr(
        worker.threading, "Thread", lambda **kwargs: SimpleNamespace(start=lambda: None)
    )

    def fail(*args, **kwargs):
        assert args[1] == "private-secret"
        assert kwargs == {"interactive": False}
        print("private-authorization-url")
        raise httpx.ReadTimeout("private-provider-body")

    monkeypatch.setattr(auth, "client_from_login_flow", fail)
    worker.main()
    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "succeeded": False,
        "failure_code": "SCHWAB_OAUTH_NETWORK_TIMEOUT",
    }
    assert "private-" not in captured.out + captured.err


def test_orphaned_worker_terminates_its_group(monkeypatch) -> None:
    killed = []
    monkeypatch.setattr(worker.os, "getppid", lambda: 1)
    monkeypatch.setattr(worker.os, "getpgrp", lambda: 12345)
    monkeypatch.setattr(worker.os, "killpg", lambda *args: killed.append(args))
    worker._stop_if_parent_exits(23456)
    assert killed == [(12345, signal.SIGTERM)]
