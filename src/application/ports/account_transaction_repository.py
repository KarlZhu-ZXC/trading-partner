"""Durable normalized account transaction repository port."""

from datetime import datetime
from typing import Protocol

from domain.common.enums import VendorId
from domain.portfolio.enums import AccountTransactionKind
from domain.portfolio.models import AccountActivityCoverageReceipt, AccountTransaction


class AccountTransactionRepository(Protocol):
    def activity_generation(self) -> tuple[object, int, int] | None: ...

    def get_many(
        self, keys: tuple[tuple[VendorId, str, str], ...]
    ) -> tuple[AccountTransaction, ...]: ...

    def append_many(
        self, transactions: tuple[AccountTransaction, ...]
    ) -> tuple[AccountTransaction, ...]: ...

    def reclassify_saved_internal_cash(
        self, transactions: tuple[AccountTransaction, ...], *, apply: bool,
    ) -> int: ...

    def list(
        self,
        *,
        providers: tuple[VendorId, ...],
        start: datetime | None,
        end: datetime | None,
        limit: int | None,
        account_refs: tuple[str, ...] = (),
        account_keys: tuple[tuple[VendorId, str], ...] | None = None,
        kinds: tuple[AccountTransactionKind, ...] = (),
        instrument_ids: tuple[str, ...] = (),
        unannotated_only: bool = False,
    ) -> tuple[AccountTransaction, ...]: ...

    def history_filter_options(
        self, *, providers: tuple[VendorId, ...], end: datetime | None,
    ) -> tuple[tuple[str, ...], tuple[str, ...]]: ...

    def list_for_note(
        self,
        instrument_id: str,
        *,
        end: datetime,
        limit: int,
        related_instrument_ids: tuple[str, ...] = (),
        excluded_instrument_ids: tuple[str, ...] = (),
        include_symbol_options: bool = True,
    ) -> tuple[AccountTransaction, ...]: ...

    def append_coverage(
        self, receipts: tuple[AccountActivityCoverageReceipt, ...]
    ) -> tuple[AccountActivityCoverageReceipt, ...]: ...

    def list_coverage(
        self,
        *,
        providers: tuple[VendorId, ...] = (),
        account_refs: tuple[str, ...] = (),
        account_keys: tuple[tuple[VendorId, str], ...] | None = None,
        limit: int | None,
        start: datetime | None = None,
        end: datetime | None = None,
    ) -> tuple[AccountActivityCoverageReceipt, ...]: ...
