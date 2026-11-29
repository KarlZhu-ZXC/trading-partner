"""Optional pinned dukascopy-node transport; Chrome runs only for WAF acquisition."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import signal
from contextlib import suppress
from pathlib import Path
from urllib.parse import urlencode, urlsplit

from application.ports.http_transport import HttpRequest, HttpResponse, HttpTransport
from domain.common.errors import (
    ProviderNotConfigured,
    ProviderRateLimitError,
    ProviderUnavailableError,
)

_ASSETS = Path(__file__).with_name("dukascopy_node")
_PROCESS_TIMEOUT_SECONDS = 90


class DukascopyNodeTransport:
    """Installed runtime opt-in; all non-candle requests retain the bounded transport."""

    def __init__(
        self,
        fallback: HttpTransport,
        *,
        runtime_root: Path,
        proxy_url: str | None = None,
        max_response_bytes: int = 20_000_000,
    ) -> None:
        self._fallback = fallback
        self._directory = runtime_root / "data/state/dukascopy-node"
        self._secrets = runtime_root / "data/secrets/dukascopy"
        self._proxy_url = proxy_url
        self._max_bytes = max_response_bytes
        self._lock = asyncio.Lock()
        self._last_finished = 0.0
        self._waf_blocked_until = 0.0

    def _environment(self) -> dict[str, str]:
        env = {k: v for k, v in os.environ.items() if k in {"PATH", "HOME", "TMPDIR", "SYSTEMROOT"}}
        env.update(DEBUG="", NODE_USE_ENV_PROXY="1")
        if self._proxy_url:
            proxy = urlsplit(self._proxy_url)
            if proxy.scheme not in {"http", "https"} or proxy.username or proxy.password:
                raise ProviderNotConfigured(
                    "Dukascopy browser proxy requires HTTP(S) without authentication"
                )
            chrome = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
            executable = str(chrome) if chrome.is_file() else shutil.which("google-chrome")
            executable = executable or shutil.which("chromium")
            if not executable:
                raise ProviderNotConfigured(
                    "Dukascopy proxy recovery requires an installed Chrome executable"
                )
            env.update(
                HTTP_PROXY=self._proxy_url,
                HTTPS_PROXY=self._proxy_url,
                NO_PROXY="localhost,127.0.0.1,::1",
                TP_DUKASCOPY_PROXY=self._proxy_url,
                TP_DUKASCOPY_CHROME=executable,
            )
        return env

    async def send(self, request: HttpRequest) -> HttpResponse:
        parsed = urlsplit(request.url)
        if parsed.hostname != "jetta.dukascopy.com" or not parsed.path.startswith("/v1/candles/"):
            return await self._fallback.send(request)
        if (
            request.method != "GET"
            or request.body
            or parsed.scheme != "https"
            or parsed.query
            or parsed.username
            or parsed.password
            or parsed.fragment
            or parsed.port not in {None, 443}
        ):
            raise ProviderUnavailableError("Invalid Dukascopy bridge request", retryable=False)
        # launchd does not load nvm/shell profiles. An owner-installed runtime
        # symlink pins the same executable used during package verification.
        pinned_node = self._directory / "node"
        node = (
            str(pinned_node.resolve())
            if pinned_node.is_file() and os.access(pinned_node, os.X_OK)
            else shutil.which("node")
        )
        package = self._directory / "node_modules/dukascopy-node/package.json"
        if not node or not package.is_file():
            raise ProviderNotConfigured(
                "Install dukascopy-node 1.51.1 and Node.js 24+ for WAF recovery"
            )
        environment = self._environment()
        self._secrets.mkdir(parents=True, exist_ok=True, mode=0o700)
        chrome_path: str | None = None
        if self._proxy_url:
            launcher = self._directory / "chrome_proxy.sh"
            if not launcher.exists():
                shutil.copyfile(_ASSETS / "chrome_proxy.sh", launcher)
                launcher.chmod(0o700)
            chrome_path = str(launcher)
        url = request.url + ("?" + urlencode(request.params) if request.params else "")
        payload = json.dumps(
            {
                "url": url,
                "maxBytes": self._max_bytes,
                "chromePath": chrome_path,
                "tokenCachePath": str(self._secrets / "waf-session.json"),
            }
        ).encode()
        async with self._lock:
            loop = asyncio.get_running_loop()
            if loop.time() < self._waf_blocked_until:
                raise ProviderUnavailableError(
                    "Dukascopy WAF recovery is cooling down",
                    retryable=False,
                    details={"vendor": "dukascopy", "error_type": "waf_challenge"},
                )
            await asyncio.sleep(max(0, 2 - (loop.time() - self._last_finished)))
            try:
                return await self._fetch(node, payload, environment)
            except ProviderUnavailableError as exc:
                if exc.details.get("error_type") in {"waf_challenge", "waf_token_failed"}:
                    self._waf_blocked_until = loop.time() + 300
                raise
            finally:
                self._last_finished = loop.time()

    async def _fetch(self, node: str, payload: bytes, env: dict[str, str]) -> HttpResponse:
        try:
            process = await asyncio.create_subprocess_exec(
                node,
                str(_ASSETS / "fetch.cjs"),
                str(self._directory),
                env=env,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
                start_new_session=True,
            )
        except OSError:
            raise ProviderNotConfigured("Dukascopy Node bridge cannot start") from None

        async def exchange() -> bytes:
            assert process.stdin and process.stdout
            process.stdin.write(payload)
            await process.stdin.drain()
            process.stdin.close()
            out = bytearray()
            while chunk := await process.stdout.read(65536):
                out.extend(chunk)
                if len(out) > self._max_bytes + 65536:
                    raise ProviderUnavailableError(
                        "Dukascopy bridge output exceeded limit", retryable=False
                    )
            await process.wait()
            return bytes(out)

        try:
            output = await asyncio.wait_for(exchange(), timeout=_PROCESS_TIMEOUT_SECONDS)
            result = json.loads(output)
            if not isinstance(result, dict) or not result.get("ok"):
                kind = (
                    result.get("error", "request_failed")
                    if isinstance(result, dict)
                    else "invalid_response"
                )
                allowed = {
                    "waf_challenge",
                    "waf_token_failed",
                    "rate_limit",
                    "node_version",
                    "package_version",
                    "output_limit",
                    "request_failed",
                    "invalid_request",
                }
                if kind == "rate_limit":
                    raise ProviderRateLimitError(
                        "Dukascopy Node bridge rate limited",
                        details={"vendor": "dukascopy", "error_type": "rate_limit"},
                    )
                raise ProviderUnavailableError(
                    "Dukascopy Node bridge could not retrieve data",
                    retryable=False,
                    details={
                        "vendor": "dukascopy",
                        "error_type": kind if kind in allowed else "invalid_response",
                    },
                )
            body = json.dumps(result["data"]).encode()
            if len(body) > self._max_bytes:
                raise ProviderUnavailableError(
                    "Dukascopy bridge output exceeded limit", retryable=False
                )
            return HttpResponse(
                status_code=200, headers={"content-type": "application/json"}, body=body
            )
        except (ValueError, KeyError, TimeoutError, BrokenPipeError):
            raise ProviderUnavailableError(
                "Dukascopy Node bridge failed or timed out", retryable=False
            ) from None
        finally:
            if process.returncode is None:
                # Let the bridge kill Playwright's separately detached browser
                # group before falling back to force-killing the Node group.
                with suppress(ProcessLookupError):
                    process.terminate()
                try:
                    await asyncio.wait_for(process.wait(), timeout=3)
                except TimeoutError:
                    with suppress(ProcessLookupError):
                        os.killpg(process.pid, signal.SIGKILL)
                    await process.wait()
