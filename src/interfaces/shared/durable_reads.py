"""Bounded synchronous durable reads outside the host event loop."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from contextvars import copy_context
from functools import partial
from weakref import WeakValueDictionary

# Active/queued calls retain their limiter; idle limiters must not retain closed loops.
_LIMITERS: WeakValueDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore] = WeakValueDictionary()


async def run_sync_read[**P, T](fn: Callable[P, T], *args: P.args, **kwargs: P.kwargs) -> T:
    """Run a read with its own session/UoW, draining it before releasing capacity.

    Cancelling a Python await cannot stop an active database thread. Keep its slot
    and drain it so cancellation never leaves a transaction using disposed resources.
    Writes and async/provider adapters retain their original execution semantics.
    """

    loop = asyncio.get_running_loop()
    limiter = _LIMITERS.setdefault(loop, asyncio.Semaphore(4))
    async with limiter:
        future = loop.run_in_executor(None, copy_context().run, partial(fn, *args, **kwargs))
        cancelled = False
        while not future.done():
            try:
                await asyncio.shield(future)
            except asyncio.CancelledError:
                cancelled = True
            except Exception:  # noqa: BLE001 - retrieve the original worker failure below
                break
        if cancelled:
            future.exception()  # Observe a late failure without replacing cancellation.
            raise asyncio.CancelledError
        return future.result()
