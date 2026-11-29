"""Index Instrument candidates for bounded durable note-context reads."""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0074_account_transaction_instrument_index"
down_revision: str | None = "0073_research_evidence_links"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index(
        "ix_account_transactions_instrument", "account_transactions", ["instrument_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_account_transactions_instrument", table_name="account_transactions")
