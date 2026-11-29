"""Schwab OAuth token health and single-session browser authorization."""

from __future__ import annotations

import json
import subprocess
import sys
import webbrowser
from collections.abc import Callable
from contextlib import redirect_stderr, redirect_stdout
from dataclasses import asdict, dataclass
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from io import StringIO
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx

from application.dto.schwab_oauth import (
    SchwabOAuthHealthDTO,
    SchwabOAuthHealthState,
)
from infrastructure.system.process_file_lock import ProcessFileLock

_REAUTHORIZATION_LIFETIME = timedelta(days=7)
_EARLY_WARNING_AGE = timedelta(days=5)
_FOREGROUND_BROWSER = "trading-partner-schwab-foreground"
_PROVIDER_FAILURE_CODES = {
    "mismatching_state": "SCHWAB_OAUTH_STATE_MISMATCH",
    "invalid_grant": "SCHWAB_OAUTH_CODE_REJECTED",
    "invalid_client": "SCHWAB_OAUTH_CLIENT_REJECTED",
    "unauthorized_client": "SCHWAB_OAUTH_CLIENT_REJECTED",
    "access_denied": "SCHWAB_OAUTH_ACCESS_DENIED",
    "missing_code": "SCHWAB_OAUTH_CODE_MISSING",
}
_FAILURE_CODES = frozenset(_PROVIDER_FAILURE_CODES.values()) | {
    "SCHWAB_OAUTH_BROWSER_OPEN_FAILED",
    "SCHWAB_OAUTH_FLOW_CANCELLED",
    "SCHWAB_OAUTH_DEPENDENCY_UNAVAILABLE",
    "SCHWAB_OAUTH_PROXY_FAILED",
    "SCHWAB_OAUTH_NETWORK_TIMEOUT",
    "SCHWAB_OAUTH_NETWORK_FAILED",
    "SCHWAB_OAUTH_LOCAL_PERMISSION_DENIED",
    "SCHWAB_OAUTH_LOCAL_IO_FAILED",
    "SCHWAB_OAUTH_CALLBACK_TIMEOUT",
    "SCHWAB_OAUTH_CALLBACK_SERVER_EXITED",
    "SCHWAB_OAUTH_PROVIDER_REJECTED",
    "SCHWAB_OAUTH_BROWSER_FLOW_FAILED",
}


class _LoginFlowError(Exception):
    def __init__(self, code: object) -> None:
        self.code = (
            code
            if isinstance(code, str) and code in _FAILURE_CODES
            else "SCHWAB_OAUTH_BROWSER_FLOW_FAILED"
        )
        super().__init__(self.code)


class _BrowserOpenError(RuntimeError):
    pass


class _ForegroundBrowser(webbrowser.BaseBrowser):
    """Ask LaunchServices to foreground the default browser on macOS."""

    def open(self, url: str, new: int = 0, autoraise: bool = True) -> bool:
        try:
            result = subprocess.run(
                ["/usr/bin/open", "-u", url],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=15,
                check=False,
            )
            if result.returncode:
                raise OSError
        except (OSError, subprocess.TimeoutExpired):
            # The SDK ignores a False browser result and would wait five minutes.
            # Do not expose the command/authorization URL in the error.
            raise _BrowserOpenError("Schwab authorization browser could not be opened") from None
        return True


def _flow_failure_code(error: BaseException) -> str:
    """Keep only closed diagnostic codes, never exception text or OAuth payloads."""
    if isinstance(error, _LoginFlowError):
        return error.code
    if isinstance(error, _BrowserOpenError):
        return "SCHWAB_OAUTH_BROWSER_OPEN_FAILED"
    if isinstance(error, KeyboardInterrupt):
        return "SCHWAB_OAUTH_FLOW_CANCELLED"
    if isinstance(error, ImportError):
        return "SCHWAB_OAUTH_DEPENDENCY_UNAVAILABLE"
    if isinstance(error, httpx.ProxyError):
        return "SCHWAB_OAUTH_PROXY_FAILED"
    if isinstance(error, httpx.TimeoutException):
        return "SCHWAB_OAUTH_NETWORK_TIMEOUT"
    if isinstance(error, httpx.RequestError):
        return "SCHWAB_OAUTH_NETWORK_FAILED"
    if isinstance(error, PermissionError):
        return "SCHWAB_OAUTH_LOCAL_PERMISSION_DENIED"
    if isinstance(error, OSError):
        return "SCHWAB_OAUTH_LOCAL_IO_FAILED"

    # Schwab dependencies remain optional outside the configured account feature.
    try:
        from authlib.common.errors import AuthlibBaseError
        from schwab.auth import RedirectServerExitedError, RedirectTimeoutError
    except ImportError:
        return "SCHWAB_OAUTH_BROWSER_FLOW_FAILED"

    if isinstance(error, RedirectTimeoutError):
        return "SCHWAB_OAUTH_CALLBACK_TIMEOUT"
    if isinstance(error, RedirectServerExitedError):
        return "SCHWAB_OAUTH_CALLBACK_SERVER_EXITED"
    if isinstance(error, AuthlibBaseError):
        provider_code = error.error if isinstance(error.error, str) else ""
        return _PROVIDER_FAILURE_CODES.get(provider_code, "SCHWAB_OAUTH_PROVIDER_REJECTED")
    return "SCHWAB_OAUTH_BROWSER_FLOW_FAILED"


class SchwabOAuthFlowState(StrEnum):
    IDLE = "IDLE"
    ACTIVE = "ACTIVE"
    SUCCEEDED = "SUCCEEDED"
    FAILED = "FAILED"
    INTERRUPTED = "INTERRUPTED"


@dataclass(frozen=True, slots=True)
class SchwabOAuthFlowStatus:
    state: SchwabOAuthFlowState
    flow_id: str | None = None
    started_at: str | None = None
    finished_at: str | None = None
    message_code: str | None = None
    retry_requires_confirmation: bool = False


class SchwabOAuthTokenInspector:
    """Read only schwab-py's stable creation timestamp from its token wrapper."""

    def __init__(self, *, token_path: Path, enabled: bool) -> None:
        self._token_path = token_path
        self._enabled = enabled

    def inspect(self, *, now: datetime) -> SchwabOAuthHealthDTO:
        checked_at = _as_utc(now)
        if not self._enabled:
            return SchwabOAuthHealthDTO(
                state=SchwabOAuthHealthState.DISABLED,
                checked_at=checked_at,
            )
        if not self._token_path.is_file():
            return SchwabOAuthHealthDTO(
                state=SchwabOAuthHealthState.REAUTH_REQUIRED,
                checked_at=checked_at,
                warning_codes=("SCHWAB_OAUTH_REAUTH_REQUIRED",),
                action_required=True,
            )
        try:
            with self._token_path.open(encoding="utf-8") as handle:
                wrapped = json.load(handle)
            if not isinstance(wrapped, dict):
                raise ValueError("token wrapper is not an object")
            raw_created_at = wrapped.get("creation_timestamp")
            if isinstance(raw_created_at, bool) or not isinstance(raw_created_at, (int, float)):
                raise ValueError("creation timestamp is missing")
            created_at = datetime.fromtimestamp(raw_created_at, tz=UTC)
            age = checked_at - created_at
            if age < timedelta(0):
                raise ValueError("creation timestamp is in the future")
        except (OSError, ValueError, TypeError, json.JSONDecodeError, OverflowError):
            return SchwabOAuthHealthDTO(
                state=SchwabOAuthHealthState.UNAVAILABLE,
                checked_at=checked_at,
                warning_codes=("SCHWAB_OAUTH_STATUS_UNAVAILABLE",),
                action_required=True,
            )

        due_at = created_at + _REAUTHORIZATION_LIFETIME
        remaining = max(0, int((due_at - checked_at).total_seconds()))
        age_seconds = int(age.total_seconds())
        warnings: tuple[str, ...]
        if age >= _REAUTHORIZATION_LIFETIME:
            state = SchwabOAuthHealthState.REAUTH_REQUIRED
            warnings = ("SCHWAB_OAUTH_REAUTH_REQUIRED",)
            action_required = True
        elif age >= _EARLY_WARNING_AGE:
            state = SchwabOAuthHealthState.EXPIRING
            warnings = ("SCHWAB_OAUTH_REAUTH_DUE_SOON",)
            action_required = False
        else:
            state = SchwabOAuthHealthState.VALID
            warnings = ()
            action_required = False
        return SchwabOAuthHealthDTO(
            state=state,
            checked_at=checked_at,
            token_created_at=created_at,
            token_age_seconds=age_seconds,
            reauthorization_due_at=due_at,
            seconds_until_reauthorization=remaining,
            warning_codes=warnings,
            action_required=action_required,
        )


class SchwabOAuthFlowManager:
    """Own one foreground browser flow and durable, credential-free status."""

    def __init__(
        self,
        *,
        client_id: str,
        client_secret: str,
        redirect_uri: str,
        token_path: Path,
        login_flow: Callable[..., Any] | None = None,
    ) -> None:
        self._client_id = client_id
        self._client_secret = client_secret
        self._redirect_uri = redirect_uri
        self._token_path = token_path
        self._lock_path = token_path.parent.parent / "locks/schwab_oauth.lock"
        self._status_path = token_path.parent.parent / "locks/schwab_oauth_status.json"
        self._login_flow = login_flow

    def status(self) -> SchwabOAuthFlowStatus:
        stored = self._read_status()
        probe = ProcessFileLock(self._lock_path)
        if not probe.acquire():
            if stored.state is SchwabOAuthFlowState.ACTIVE:
                return stored
            return SchwabOAuthFlowStatus(
                state=SchwabOAuthFlowState.ACTIVE,
                flow_id=stored.flow_id,
                started_at=stored.started_at,
                message_code="SCHWAB_OAUTH_ALREADY_RUNNING",
            )
        probe.release()
        if stored.state is SchwabOAuthFlowState.ACTIVE:
            return SchwabOAuthFlowStatus(
                state=SchwabOAuthFlowState.INTERRUPTED,
                flow_id=stored.flow_id,
                started_at=stored.started_at,
                finished_at=stored.finished_at,
                message_code="SCHWAB_OAUTH_FLOW_INTERRUPTED",
                retry_requires_confirmation=True,
            )
        return stored

    def token_health(self, *, now: datetime | None = None) -> SchwabOAuthHealthDTO:
        return SchwabOAuthTokenInspector(
            token_path=self._token_path,
            enabled=True,
        ).inspect(now=now or datetime.now(tz=UTC))

    def renew(self, *, confirm_retry_after_failure: bool = False) -> SchwabOAuthFlowStatus:
        previous = self.status()
        if previous.state is SchwabOAuthFlowState.ACTIVE:
            return previous
        if (
            previous.state in {SchwabOAuthFlowState.FAILED, SchwabOAuthFlowState.INTERRUPTED}
            and not confirm_retry_after_failure
        ):
            return SchwabOAuthFlowStatus(
                state=previous.state,
                flow_id=previous.flow_id,
                started_at=previous.started_at,
                finished_at=previous.finished_at,
                message_code="SCHWAB_OAUTH_RETRY_REQUIRES_CONFIRMATION",
                retry_requires_confirmation=True,
            )

        lock = ProcessFileLock(self._lock_path)
        if not lock.acquire():
            return self.status()
        flow_id = f"oauth_{uuid4()}"
        started_at = datetime.now(tz=UTC).isoformat()
        active = SchwabOAuthFlowStatus(
            state=SchwabOAuthFlowState.ACTIVE,
            flow_id=flow_id,
            started_at=started_at,
            message_code="SCHWAB_OAUTH_BROWSER_FLOW_ACTIVE",
        )
        self._write_status(active)
        try:
            self._token_path.parent.mkdir(parents=True, exist_ok=True)
            self._token_path.parent.chmod(0o700)
            login_flow = self._login_flow
            if login_flow is None:
                if sys.platform == "darwin":
                    from infrastructure.providers.account.schwab_oauth_worker import run_login_flow

                    login_flow = run_login_flow
                else:
                    from schwab.auth import client_from_login_flow

                    login_flow = client_from_login_flow
            browser_options: dict[str, str] = {}
            if sys.platform == "darwin":
                webbrowser.register(_FOREGROUND_BROWSER, None, _ForegroundBrowser())
                browser_options["requested_browser"] = _FOREGROUND_BROWSER
            # schwab-py prints the authorization URL (including OAuth state) to
            # stdout. The browser still opens, but raw OAuth parameters must not
            # enter Codex/automation logs.
            with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                login_flow(
                    self._client_id,
                    self._client_secret,
                    self._redirect_uri,
                    str(self._token_path),
                    callback_timeout=300,
                    interactive=False,
                    **browser_options,
                )
            self._token_path.chmod(0o600)
        except (Exception, KeyboardInterrupt) as error:
            failed = SchwabOAuthFlowStatus(
                state=SchwabOAuthFlowState.FAILED,
                flow_id=flow_id,
                started_at=started_at,
                finished_at=datetime.now(tz=UTC).isoformat(),
                message_code=_flow_failure_code(error),
                retry_requires_confirmation=True,
            )
            self._write_status(failed)
            return failed
        finally:
            lock.release()

        succeeded = SchwabOAuthFlowStatus(
            state=SchwabOAuthFlowState.SUCCEEDED,
            flow_id=flow_id,
            started_at=started_at,
            finished_at=datetime.now(tz=UTC).isoformat(),
            message_code="SCHWAB_OAUTH_REAUTHORIZED",
        )
        self._write_status(succeeded)
        return succeeded

    def _read_status(self) -> SchwabOAuthFlowStatus:
        if not self._status_path.is_file():
            return SchwabOAuthFlowStatus(state=SchwabOAuthFlowState.IDLE)
        try:
            raw = json.loads(self._status_path.read_text(encoding="utf-8"))
            return SchwabOAuthFlowStatus(
                state=SchwabOAuthFlowState(str(raw["state"])),
                flow_id=_optional_string(raw.get("flow_id")),
                started_at=_optional_string(raw.get("started_at")),
                finished_at=_optional_string(raw.get("finished_at")),
                message_code=_optional_string(raw.get("message_code")),
                retry_requires_confirmation=bool(raw.get("retry_requires_confirmation", False)),
            )
        except (OSError, ValueError, TypeError, KeyError, json.JSONDecodeError):
            return SchwabOAuthFlowStatus(
                state=SchwabOAuthFlowState.FAILED,
                message_code="SCHWAB_OAUTH_STATUS_UNAVAILABLE",
                retry_requires_confirmation=True,
            )

    def _write_status(self, status: SchwabOAuthFlowStatus) -> None:
        self._status_path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self._status_path.with_suffix(".tmp")
        temporary.write_text(
            json.dumps(asdict(status), ensure_ascii=False, sort_keys=True),
            encoding="utf-8",
        )
        temporary.chmod(0o600)
        temporary.replace(self._status_path)


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("now must be timezone-aware")
    return value.astimezone(UTC)


def _optional_string(value: object) -> str | None:
    return value if isinstance(value, str) and value else None
