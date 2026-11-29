"""Optional SDK transport boundaries; fixtures never use a real browser or network."""

from __future__ import annotations

import asyncio
import json
import shutil
import subprocess
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import pytest

from application.ports.http_transport import HttpRequest, HttpResponse
from domain.common.errors import (
    ProviderNotConfigured,
    ProviderRateLimitError,
    ProviderUnavailableError,
)
from infrastructure.providers.cross_asset import dukascopy_node_bridge as bridge_module
from infrastructure.providers.cross_asset.dukascopy_node_bridge import DukascopyNodeTransport

_URL = "https://jetta.dukascopy.com/v1/candles/minute/XAU-USD/BID"


def _request(url: str = _URL, **overrides: object) -> HttpRequest:
    fields = dict(
        method="GET", url=url, params={"from": "1234"}, headers={}, body=None, timeout_seconds=15
    )
    fields.update(overrides)
    return HttpRequest(**fields)  # type: ignore[arg-type]


def _installed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> DukascopyNodeTransport:
    directory = tmp_path / "data/state/dukascopy-node/node_modules/dukascopy-node"
    directory.mkdir(parents=True)
    (directory / "package.json").write_text('{"version":"1.51.1"}')
    monkeypatch.setattr(bridge_module.shutil, "which", lambda _: "/fixture/node")
    return DukascopyNodeTransport(AsyncMock(), runtime_root=tmp_path)


@pytest.mark.asyncio
async def test_metadata_and_other_providers_keep_original_transport(tmp_path: Path) -> None:
    response = HttpResponse(200, {}, b"metadata")
    fallback = AsyncMock()
    fallback.send.return_value = response
    transport = DukascopyNodeTransport(fallback, runtime_root=tmp_path)
    for url in ("https://jetta.dukascopy.com/v1/instruments/XAU-USD", "https://example.com/"):
        request = _request(url)
        assert await transport.send(request) is response
    assert fallback.send.await_count == 2


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "overrides",
    [
        {"method": "POST"},
        {"body": b"secret"},
        {"url": _URL.replace("https:", "http:")},
        {"url": _URL + "?secret=value"},
        {"url": _URL.replace("https://", "https://owner:secret@")},
        {"url": _URL + "#secret"},
        {"url": _URL.replace(".com/", ".com:8443/")},
    ],
)
async def test_invalid_bridge_requests_never_start_a_child(tmp_path: Path, overrides: dict) -> None:
    transport = DukascopyNodeTransport(AsyncMock(), runtime_root=tmp_path)
    with pytest.raises(ProviderUnavailableError, match="Invalid Dukascopy bridge request"):
        await transport.send(_request(**overrides))


@pytest.mark.asyncio
async def test_missing_optional_sdk_is_explicit(tmp_path: Path) -> None:
    transport = DukascopyNodeTransport(AsyncMock(), runtime_root=tmp_path)
    with pytest.raises(ProviderNotConfigured, match="Install dukascopy-node"):
        await transport.send(_request())


@pytest.mark.asyncio
async def test_runtime_node_pin_works_without_shell_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    transport = _installed(tmp_path, monkeypatch)
    executable = tmp_path / "installed-node"
    executable.write_text("fixture executable")
    executable.chmod(0o700)
    (tmp_path / "data/state/dukascopy-node/node").symlink_to(executable)
    monkeypatch.setattr(bridge_module.shutil, "which", lambda _: None)
    fetch = AsyncMock(return_value=HttpResponse(200, {}, b"{}"))
    monkeypatch.setattr(transport, "_fetch", fetch)
    await transport.send(_request())
    assert fetch.call_args.args[0] == str(executable.resolve())


def test_child_does_not_inherit_credentials(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("API_KEY", "fixture-private-key")
    monkeypatch.setenv("DEBUG", "*")
    monkeypatch.setenv("NODE_OPTIONS", "--inspect")
    env = DukascopyNodeTransport(AsyncMock(), runtime_root=tmp_path)._environment()
    assert "API_KEY" not in env
    assert "NODE_OPTIONS" not in env
    assert env["DEBUG"] == ""
    assert env["NODE_USE_ENV_PROXY"] == "1"


def test_authenticated_proxy_fails_without_disclosing_value(tmp_path: Path) -> None:
    transport = DukascopyNodeTransport(
        AsyncMock(), runtime_root=tmp_path, proxy_url="http://owner:private@proxy.invalid"
    )
    with pytest.raises(ProviderNotConfigured) as exc:
        transport._environment()
    assert "private" not in str(exc.value)
    assert "proxy.invalid" not in str(exc.value)


def _child(output: bytes, *, finish: bool = True) -> Mock:
    process = Mock()
    process.stdin.drain = AsyncMock()
    process.stdout = asyncio.StreamReader()
    process.stdout.feed_data(output)
    if finish:
        process.stdout.feed_eof()
    process.returncode = 0 if finish else None
    process.pid = 999999
    process.wait = AsyncMock(return_value=0)
    return process


@pytest.mark.asyncio
async def test_raw_json_and_private_session_path_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    transport = _installed(tmp_path, monkeypatch)
    data = {"timestamp": 1234, "closes": [0, 1]}
    process = _child(json.dumps({"ok": True, "data": data, "tokenUsed": True}).encode())
    spawn = AsyncMock(return_value=process)
    monkeypatch.setattr(bridge_module.asyncio, "create_subprocess_exec", spawn)
    response = await transport.send(_request())
    assert response.status_code == 200
    assert json.loads(response.body) == data
    argv, options = spawn.call_args
    assert len(argv) == 3  # Token values and request parameters never appear in argv.
    assert options["stderr"] == asyncio.subprocess.DEVNULL
    assert options["start_new_session"] is True
    payload = json.loads(process.stdin.write.call_args.args[0])
    assert payload["url"] == _URL + "?from=1234"
    assert payload["tokenCachePath"] == str(tmp_path / "data/secrets/dukascopy/waf-session.json")
    assert (tmp_path / "data/secrets/dukascopy").stat().st_mode & 0o777 == 0o700


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("output", "expected"),
    [
        (b'{"ok":false,"error":"waf_token_failed"}', "waf_token_failed"),
        (b'{"ok":false,"error":"private-token"}', "invalid_response"),
        (b"[]", "invalid_response"),
    ],
)
async def test_only_safe_error_categories_escape_child(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, output: bytes, expected: str
) -> None:
    transport = _installed(tmp_path, monkeypatch)
    monkeypatch.setattr(
        bridge_module.asyncio, "create_subprocess_exec", AsyncMock(return_value=_child(output))
    )
    with pytest.raises(ProviderUnavailableError) as exc:
        await transport.send(_request())
    assert exc.value.details["error_type"] == expected
    assert "private-token" not in str(exc.value.details)
    assert exc.value.retryable is False


@pytest.mark.asyncio
async def test_sdk_429_retains_rate_limit_type(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    transport = _installed(tmp_path, monkeypatch)
    monkeypatch.setattr(
        bridge_module.asyncio,
        "create_subprocess_exec",
        AsyncMock(return_value=_child(b'{"ok":false,"error":"rate_limit","status":429}')),
    )
    with pytest.raises(ProviderRateLimitError):
        await transport.send(_request())


@pytest.mark.asyncio
async def test_stuck_child_is_killed_with_its_browser_group(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    transport = _installed(tmp_path, monkeypatch)
    process = _child(b"", finish=False)
    monkeypatch.setattr(
        bridge_module.asyncio, "create_subprocess_exec", AsyncMock(return_value=process)
    )
    monkeypatch.setattr(bridge_module, "_PROCESS_TIMEOUT_SECONDS", 0.01)
    kill = Mock()
    monkeypatch.setattr(bridge_module.os, "killpg", kill)
    with pytest.raises(ProviderUnavailableError, match="timed out"):
        await transport.send(_request())
    process.terminate.assert_called_once()
    kill.assert_not_called()
    process.wait.assert_awaited_once()


@pytest.mark.asyncio
async def test_output_is_bounded(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    transport = _installed(tmp_path, monkeypatch)
    transport._max_bytes = 10
    process = _child(b"x" * 70000)
    monkeypatch.setattr(
        bridge_module.asyncio, "create_subprocess_exec", AsyncMock(return_value=process)
    )
    with pytest.raises(ProviderUnavailableError, match="exceeded limit"):
        await transport.send(_request())


@pytest.mark.asyncio
async def test_queued_requests_do_not_repeat_failed_waf_recovery(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    transport = _installed(tmp_path, monkeypatch)
    fetch = AsyncMock(
        side_effect=ProviderUnavailableError(
            "SDK failure", retryable=False, details={"error_type": "waf_token_failed"}
        )
    )
    monkeypatch.setattr(transport, "_fetch", fetch)
    results = await asyncio.gather(
        transport.send(_request()), transport.send(_request()), return_exceptions=True
    )
    assert all(isinstance(result, ProviderUnavailableError) for result in results)
    fetch.assert_awaited_once()


@pytest.fixture
def node24() -> str:
    node = shutil.which("node")
    if node is None:
        pytest.skip("Optional Node SDK not installed")
    version = subprocess.run([node, "--version"], capture_output=True, text=True, check=True)
    if int(version.stdout.lstrip("v").split(".")[0]) < 24:
        pytest.skip("Optional Node SDK bridge requires Node 24+")
    return node


@pytest.mark.parametrize(
    ("url", "version", "expected_error"),
    [
        (_URL, "1.51.1", None),
        (_URL.replace("jetta.dukascopy.com", "untrusted.invalid"), "1.51.1", "invalid_request"),
        (_URL.replace("XAU-USD", "UNSUPPORTED"), "1.51.1", "invalid_request"),
        (_URL + "?token=private", "1.51.1", "invalid_request"),
        (_URL, "1.51.0", "package_version"),
        (_URL, "1.51.2", "package_version"),
    ],
)
def test_node_helper_enforces_scope_version_and_sdk_options(
    tmp_path: Path, node24: str, url: str, version: str, expected_error: str | None
) -> None:
    package = tmp_path / "node_modules/dukascopy-node"
    package.mkdir(parents=True)
    (package / "package.json").write_text(json.dumps({"version": version, "main": "index.cjs"}))
    (package / "index.cjs").write_text("""
exports.BufferFetcher = class {
  constructor(options) {
    if (options.batchSize !== 1 || options.retryCount !== 0 ||
        options.rateLimitRetryCount !== 0 || options.wafMode !== 'auto' ||
        options.failAfterRetryCount !== true) throw new Error('unsafe_options');
  }
  async fetch(urls) { return [{buffer: Buffer.from('{"times":[0]}')}]; }
};
""")
    result = subprocess.run(
        [node24, str(bridge_module._ASSETS / "fetch.cjs"), str(tmp_path)],
        input=json.dumps(
            {"url": url, "maxBytes": 1000, "tokenCachePath": str(tmp_path / "session.json")}
        ),
        capture_output=True,
        text=True,
        timeout=5,
    )
    output = json.loads(result.stdout)
    if expected_error is None:
        assert output == {"ok": True, "data": {"times": [0]}, "tokenUsed": False}
        assert result.returncode == 0
    else:
        assert output["error"] == expected_error
        assert "private" not in result.stdout
        assert result.returncode == 1
