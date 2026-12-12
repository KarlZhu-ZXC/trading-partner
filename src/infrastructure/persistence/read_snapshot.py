"""Connection-local generation for reusing projections from committed SQLite reads."""

import sqlite3

from sqlalchemy.engine import Connection


def sqlite_read_generation(connection: Connection) -> tuple[int, int] | None:
    driver = connection.connection.driver_connection
    if not isinstance(driver, sqlite3.Connection):
        return None
    if driver.in_transaction:
        # Never publish a projection that might include this caller's uncommitted rows.
        return None
    connection.exec_driver_sql("BEGIN")
    # The snapshot includes the generation read and all following page queries.
    # data_version only observes other connections. total_changes covers this one.
    version = connection.exec_driver_sql("PRAGMA data_version").scalar_one()
    return version, driver.total_changes
