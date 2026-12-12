"""Record exact per-monitor event counts for new evaluation receipts."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0078_monitor_event_counts"
down_revision: str | None = "0077_transaction_order_source"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("monitor_runs", sa.Column("event_counts_json", sa.Text(), nullable=True))


def downgrade() -> None:
    if op.get_bind().scalar(sa.text(
        "SELECT 1 FROM monitor_runs WHERE event_counts_json IS NOT NULL LIMIT 1"
    )) is not None:
        raise RuntimeError("Restore a verified backup to discard monitor event counts")
    op.drop_column("monitor_runs", "event_counts_json")
