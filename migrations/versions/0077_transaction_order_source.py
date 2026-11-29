"""Preserve source order references with exact trade transactions."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0077_transaction_order_source"
down_revision: str | None = "0076_account_funds_details"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("account_transactions", sa.Column("provider_order_id", sa.Text(), nullable=True))


def downgrade() -> None:
    if op.get_bind().scalar(sa.text(
        "SELECT 1 FROM account_transactions WHERE provider_order_id IS NOT NULL LIMIT 1",
    )) is not None:
        raise RuntimeError("Cannot remove recorded order sources; restore a verified backup")
    op.drop_column("account_transactions", "provider_order_id")
