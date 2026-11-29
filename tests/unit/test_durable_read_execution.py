from __future__ import annotations

import asyncio
import threading
from contextvars import ContextVar
from typing import Any

import pytest

from interfaces.capabilities.policy import APPEND, READ_DURABLE
from interfaces.capabilities.registration import (
    _copy_handler,
    _register_dispatch_tool,
    _register_flat_dispatch_tool,
    _spec,
)
from interfaces.capabilities.registry import (
    CapabilityConfirmationRequiredError,
    CompactCapabilityRegistry,
)
from interfaces.shared.durable_reads import run_sync_read


@pytest.mark.parametrize("path", ["direct", "grouped", "flat", "copied"])
@pytest.mark.asyncio
async def test_durable_read_keeps_loop_responsive_and_context(path: str) -> None:
    loop = asyncio.get_running_loop()
    started = asyncio.Event()
    release = threading.Event()
    context = ContextVar("synthetic_read_context", default="missing")
    context.set("synthetic")

    def read() -> dict[str, str]:
        loop.call_soon_threadsafe(started.set)
        assert release.wait(2), "Synthetic read was not released"
        return {"context": context.get()}

    registry = CompactCapabilityRegistry()
    arguments: dict[str, Any] = {}
    if path == "direct":
        registry.add_capability(read, name="read", policy=READ_DURABLE)
    elif path == "copied":
        _copy_handler(registry, adapter=read, policy=READ_DURABLE)
    else:
        register = _register_dispatch_tool if path == "grouped" else _register_flat_dispatch_tool
        register(registry, name="read", description="Synthetic read",
                 variants=(_spec("read", read),), policy=READ_DURABLE)
        arguments = {"request": {"operation": "read"}}
    pending = asyncio.create_task(registry.invoke_uncompacted("read", arguments))
    try:
        await asyncio.wait_for(started.wait(), timeout=1)
        assert not pending.done()  # The host can handle another event before the read finishes.
    finally:
        release.set()
    assert await pending == {"context": "synthetic"}


@pytest.mark.asyncio
async def test_cancelled_read_drains_and_keeps_capacity_until_worker_finishes() -> None:
    loop = asyncio.get_running_loop()
    started = [asyncio.Event() for _ in range(6)]
    releases = [threading.Event() for _ in range(6)]

    def read(index: int) -> int:
        loop.call_soon_threadsafe(started[index].set)
        assert releases[index].wait(3), "Synthetic read was not released"
        return index

    tasks = [asyncio.create_task(run_sync_read(read, index)) for index in range(4)]
    try:
        await asyncio.wait_for(asyncio.gather(*(item.wait() for item in started[:4])), 1)
        tasks.append(asyncio.create_task(run_sync_read(read, 4)))
        tasks.append(asyncio.create_task(run_sync_read(read, 5)))
        await asyncio.sleep(0)
        tasks[5].cancel()
        with pytest.raises(asyncio.CancelledError):
            await tasks[5]
        assert not started[5].is_set()  # Cancelling a queued call must not launch a worker.
        tasks[0].cancel()
        await asyncio.sleep(0)
        tasks[0].cancel()  # Repeated cancellation must not abandon the worker/session.
        await asyncio.sleep(0)
        assert not tasks[0].done()
        assert not started[4].is_set()
        releases[0].set()
        with pytest.raises(asyncio.CancelledError):
            await tasks[0]
        await asyncio.wait_for(started[4].wait(), 1)
    finally:
        for release in releases:
            release.set()
        await asyncio.gather(*tasks, return_exceptions=True)


@pytest.mark.asyncio
async def test_worker_failure_reaches_caller_and_releases_capacity() -> None:
    def fail() -> None:
        raise ValueError("Synthetic read failure")

    with pytest.raises(ValueError, match="Synthetic read failure"):
        await run_sync_read(fail)
    assert await run_sync_read(lambda: "recovered") == "recovered"


@pytest.mark.asyncio
async def test_writes_keep_confirmation_and_calling_thread() -> None:
    owner_thread = threading.get_ident()
    calls: list[int] = []

    def append() -> dict[str, bool]:
        calls.append(threading.get_ident())
        return {"ok": True}

    registry = CompactCapabilityRegistry()
    _register_dispatch_tool(registry, name="append", description="Synthetic append",
                            variants=(_spec("append", append),), policy=APPEND)
    with pytest.raises(CapabilityConfirmationRequiredError):
        await registry.invoke_uncompacted("append", {"request": {"operation": "append"}})
    assert not calls
    await registry.invoke_uncompacted(
        "append", {"request": {"operation": "append"}}, confirmation="append",
    )
    assert calls == [owner_thread]
