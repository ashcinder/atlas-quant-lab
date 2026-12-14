"""SQLite connections owned by one store operation."""

import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path


@contextmanager
def transaction(
    path: Path, *, timeout: float = 5, rows: bool = True,
    foreign_keys: bool = False, wal: bool = False,
) -> Iterator[sqlite3.Connection]:
    # Connection.__exit__ commits or rolls back, but never closes the handle.
    with closing(sqlite3.connect(path, timeout=timeout)) as db, db:
        if rows:
            db.row_factory = sqlite3.Row
        if foreign_keys:
            db.execute("PRAGMA foreign_keys=ON")
        if wal:
            db.execute("PRAGMA journal_mode=WAL")
        yield db
