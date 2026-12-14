"""Bounded subprocess transport shared by restricted text CLI adapters."""

from __future__ import annotations

import asyncio
import os
import signal
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path

from domain.common.errors import (
    ProviderNotConfigured,
    ProviderTimeoutError,
    ProviderUnavailableError,
)

_OUTPUT_LIMIT = 2_000_000


async def run_note_cli(
    executable: str,
    args: tuple[str, ...],
    payload: bytes,
    root: Path,
    env: dict[str, str],
    timeout: float,
    *,
    on_failure: Callable[[bytes], object] | None = None,
) -> bytes:
    try:
        process = await asyncio.create_subprocess_exec(
            executable,
            *args,
            cwd=root,
            env=env,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
        )
    except OSError as error:
        raise ProviderNotConfigured("Model CLI cannot be started") from error

    async def read(stream: asyncio.StreamReader | None) -> bytes:
        assert stream is not None
        chunks = bytearray()
        while chunk := await stream.read(65536):
            chunks.extend(chunk)
            if len(chunks) > _OUTPUT_LIMIT:
                raise ProviderUnavailableError(
                    "Model CLI output exceeded its limit",
                    details={"stage": "process", "failure_kind": "output_limit"},
                    retryable=False,
                )
        return bytes(chunks)

    async def exchange() -> bytes:
        assert process.stdin is not None
        process.stdin.write(payload)
        try:
            await process.stdin.drain()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            process.stdin.close()
        stdout, _ = await asyncio.gather(*readers)
        await process.wait()
        if process.returncode:
            if stdout and on_failure is not None:
                on_failure(stdout)  # Recover only closed, typed error metadata.
            raise ProviderUnavailableError(
                "Model CLI process failed",
                details={
                    "stage": "process",
                    "failure_kind": "exit_code",
                    "exit_code": process.returncode,
                },
            )
        return stdout

    readers = [
        asyncio.create_task(read(process.stdout)),
        asyncio.create_task(read(process.stderr)),
    ]
    try:
        return await asyncio.wait_for(exchange(), timeout)
    except TimeoutError as error:
        raise ProviderTimeoutError("Model CLI timed out") from error
    finally:
        # Kill the group even after parent exit: no helper may retain a
        # private temporary directory or outlive cancellation.
        with suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        await process.wait()
        for reader in readers:
            reader.cancel()
        await asyncio.gather(*readers, return_exceptions=True)
