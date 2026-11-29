"""Run SDK authorization with a private process environment and loopback bypass."""

from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
import webbrowser
from contextlib import redirect_stderr, redirect_stdout, suppress
from urllib.request import getproxies

from infrastructure.providers.account.schwab_oauth import (
    _FOREGROUND_BROWSER,
    _flow_failure_code,
    _ForegroundBrowser,
    _LoginFlowError,
)


def _login_environment() -> dict[str, str]:
    environment = dict(os.environ)
    proxies = getproxies()
    if sys.platform == "darwin" and not any(proxies.get(key) for key in ("http", "https", "all")):
        # urllib's macOS SOCKS entry may omit the port. Read the active system
        # fields instead; never hard-code an owner's local proxy address.
        try:
            result = subprocess.run(
                ["/usr/sbin/scutil", "--proxy"],
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            raise _LoginFlowError("SCHWAB_OAUTH_PROXY_FAILED") from None
        if result.returncode:
            raise _LoginFlowError("SCHWAB_OAUTH_PROXY_FAILED")
        fields = dict(re.findall(r"^\s*([^:\s]+)\s*:\s*(.*?)\s*$", result.stdout, re.MULTILINE))
        if fields.get("SOCKSEnable") == "1":
            host = fields.get("SOCKSProxy", "").strip()
            port = fields.get("SOCKSPort", "")
            if (
                not host
                or any(char in host for char in "/@?# \t\r\n")
                or not port.isdecimal()
                or not 1 <= int(port) <= 65535
            ):
                raise _LoginFlowError("SCHWAB_OAUTH_PROXY_FAILED")
            if ":" in host and not host.startswith("["):
                host = f"[{host}]"
            proxy = f"socks5h://{host}:{port}"
            environment["ALL_PROXY"] = proxy
            environment["all_proxy"] = proxy
    bypass = {
        value.strip()
        for key in ("no_proxy", "NO_PROXY")
        for value in environment.get(key, "").split(",")
        if value.strip()
    } | {"127.0.0.1", "localhost", "::1"}
    environment["NO_PROXY"] = environment["no_proxy"] = ",".join(sorted(bypass))
    return environment


def run_login_flow(
    client_id: str,
    client_secret: str,
    redirect_uri: str,
    token_path: str,
    **options: object,
) -> None:
    # Credentials travel over stdin, never argv, files, diagnostics or browser URLs
    # returned to the host. Only this worker receives the system SOCKS fallback.
    process = subprocess.Popen(
        [sys.executable, "-m", "infrastructure.providers.account.schwab_oauth_worker"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        env=_login_environment(),
        start_new_session=True,
    )
    try:
        output, _ = process.communicate(
            json.dumps(
                {
                    "client_id": client_id,
                    "client_secret": client_secret,
                    "redirect_uri": redirect_uri,
                    "token_path": token_path,
                    "options": options,
                }
            ),
            timeout=330,
        )
        try:
            result = json.loads(output)
        except (ValueError, TypeError):
            raise _LoginFlowError(None) from None
        if not isinstance(result, dict) or process.returncode != 0:
            raise _LoginFlowError(None)
        if result.get("succeeded") is not True:
            raise _LoginFlowError(result.get("failure_code"))
    finally:
        # The SDK callback server shares the isolated group. Drain it even when
        # the worker times out or exits before its own cleanup completes.
        with suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        process.wait()


def _stop_if_parent_exits(parent_pid: int) -> None:
    while os.getppid() == parent_pid:
        time.sleep(1)
    with suppress(ProcessLookupError):
        os.killpg(os.getpgrp(), signal.SIGTERM)


def main() -> None:
    def stop(_signal: int, _frame: object) -> None:
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)
    threading.Thread(target=_stop_if_parent_exits, args=(os.getppid(),), daemon=True).start()
    result: dict[str, object]
    try:
        with open(os.devnull, "w") as quiet, redirect_stdout(quiet), redirect_stderr(quiet):
            from schwab.auth import client_from_login_flow

            value = json.load(sys.stdin)
            if sys.platform == "darwin":
                webbrowser.register(_FOREGROUND_BROWSER, None, _ForegroundBrowser())
            client_from_login_flow(
                value["client_id"],
                value["client_secret"],
                value["redirect_uri"],
                value["token_path"],
                **value["options"],
            )
        result = {"succeeded": True}
    except (Exception, KeyboardInterrupt) as error:
        result = {"succeeded": False, "failure_code": _flow_failure_code(error)}
    print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
