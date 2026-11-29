"""The note-ledger index changes query access without rewriting durable facts."""

from __future__ import annotations

from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text

PREVIOUS = "0073_research_evidence_links"
REVISION = "0074_account_transaction_instrument_index"
INDEX = "ix_account_transactions_instrument"


def test_transaction_instrument_index_upgrade_and_downgrade_preserve_rows(
    tmp_path: Path, project_root: Path,
) -> None:
    database_url = f"sqlite:///{tmp_path / 'synthetic-ledger.sqlite3'}"
    config = Config(str(project_root / "alembic.ini"))
    config.set_main_option("script_location", str(project_root / "migrations"))
    config.attributes["database_url"] = database_url
    command.upgrade(config, PREVIOUS)
    engine = create_engine(database_url)
    try:
        with engine.begin() as connection:
            connection.execute(text(
                "INSERT INTO account_transactions (provider,account_ref,provider_transaction_id,"
                "instrument_id,kind,side,quantity,price,fees,currency,occurred_at,cash_amount,"
                "source_type,mapping_version) VALUES "
                "('schwab','synthetic','1','equity:US:SYNM','trade','buy','1','100',NULL,'USD',"
                "'2026-10-01T08:00:00.000123+08:00',NULL,'SYNTHETIC','synthetic_v1'),"
                "('schwab','synthetic','2',NULL,'dividend',NULL,NULL,NULL,NULL,'USD',"
                "'2026-10-01T00:00:00+00:00','1','SYNTHETIC','synthetic_v1')"
            ))
            before = connection.execute(text("SELECT * FROM account_transactions")).all()
        for target, indexed in ((REVISION, True), (PREVIOUS, False), (REVISION, True)):
            if indexed:
                command.upgrade(config, target)
            else:
                command.downgrade(config, target)
            indexes = {item["name"]: item for item in inspect(engine).get_indexes(
                "account_transactions"
            )}
            assert (INDEX in indexes) is indexed
            if indexed:
                assert indexes[INDEX]["column_names"] == ["instrument_id"]
            with engine.connect() as connection:
                assert connection.execute(
                    text("SELECT * FROM account_transactions")
                ).all() == before
                assert connection.execute(
                    text("SELECT version_num FROM alembic_version")
                ).scalar_one() == target
    finally:
        engine.dispose()


def test_order_source_migration_preserves_old_fill_and_blocks_loss(
    migrated_sqlite_url: str, project_root: Path,
) -> None:
    config = Config(str(project_root / "alembic.ini"))
    config.set_main_option("script_location", str(project_root / "migrations"))
    config.attributes["database_url"] = migrated_sqlite_url
    previous = "0076_account_funds_details"
    command.downgrade(config, previous)
    engine = create_engine(migrated_sqlite_url)
    try:
        with engine.begin() as connection:
            connection.execute(text(
                "INSERT INTO account_transactions (provider,account_ref,provider_transaction_id,"
                "instrument_id,kind,side,quantity,price,currency,occurred_at,source_type,"
                "mapping_version) VALUES ('schwab','synthetic','1','equity:US:SYNM','trade',"
                "'buy','1','100','USD','2026-10-01T00:00:00+00:00','TRADE','schwab_activity_v1')"
            ))
        command.upgrade(config, "head")
        with engine.begin() as connection:
            assert connection.execute(text(
                "SELECT price, provider_order_id FROM account_transactions"
            )).one() == ("100", None)
            connection.execute(text("UPDATE account_transactions SET provider_order_id='12345'"))
        with pytest.raises(RuntimeError, match="Cannot remove recorded order sources"):
            command.downgrade(config, previous)
        with engine.connect() as connection:
            assert connection.execute(text(
                "SELECT price, provider_order_id FROM account_transactions"
            )).one() == ("100", "12345")
    finally:
        engine.dispose()
