"""Keep reported funds details with their immutable account snapshots."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0076_account_funds_details"
down_revision: str | None = "0075_research_source_locators"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("account_snapshots", sa.Column("funds_details_json", sa.Text(), nullable=True))


def downgrade() -> None:
    if op.get_bind().scalar(sa.text(
        "SELECT 1 FROM account_snapshots WHERE funds_details_json IS NOT NULL LIMIT 1",
    )) is not None:
        raise RuntimeError("Cannot remove observed funds details; restore a verified backup")
    op.drop_column("account_snapshots", "funds_details_json")
