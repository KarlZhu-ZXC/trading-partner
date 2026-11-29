"""Keep confirmed field/block locations with immutable evidence-impact versions."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0075_research_source_locators"
down_revision: str | None = "0074_account_transaction_instrument_index"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("evidence_impacts") as batch:
        batch.add_column(sa.Column("source_locator_json", sa.Text(), nullable=True))
        batch.add_column(sa.Column("source_reviewed_as_of", sa.Text(), nullable=True))
        batch.create_check_constraint(
            "ck_evidence_impacts_locator_pair",
            "(source_locator_json IS NULL AND source_reviewed_as_of IS NULL) OR "
            "(source_locator_json IS NOT NULL AND source_reviewed_as_of IS NOT NULL)",
        )


def downgrade() -> None:
    connection = op.get_bind()
    if (
        connection.scalar(
            sa.text(
                "SELECT 1 FROM evidence_impacts WHERE source_locator_json IS NOT NULL "
                "OR source_reviewed_as_of IS NOT NULL LIMIT 1"
            )
        )
        is not None
    ):
        raise RuntimeError("Cannot remove reviewed source locations; restore a verified backup")
    # Every candidate status is durable history, including rejected/withdrawn
    # proposals; old validators cannot faithfully read a locator-bearing payload.
    if (
        connection.scalar(
            sa.text(
                "SELECT 1 FROM candidate_thesis_revisions WHERE "
                "(json_type(payload_json, '$.source_locator') NOT IN ('null') "
                "OR json_type(payload_json, '$.source_reviewed_as_of') NOT IN ('null')) LIMIT 1"
            )
        )
        is not None
    ):
        raise RuntimeError("Cannot remove source-location candidates; restore a verified backup")
    with op.batch_alter_table("evidence_impacts") as batch:
        batch.drop_constraint("ck_evidence_impacts_locator_pair", type_="check")
        batch.drop_column("source_reviewed_as_of")
        batch.drop_column("source_locator_json")
