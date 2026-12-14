import sqlite3
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import get_args, get_type_hints

import pytest

from app import strategy_runtime as runtime
from app.database import transaction
from app.strategy_runtime import (
    AccountLink,
    Environment,
    Market,
    ReleaseCreate,
    RunCreate,
    RunStatus,
    StrategyRuntimeScheduler,
    StrategyRuntimeStore,
    SubscriptionCreate,
    runtime_router,
)
from tests.test_strategy_runtime import release


def test_runtime_imports_and_clock(tmp_path, monkeypatch):
    assert runtime.transaction is transaction
    assert get_args(Market) == ("CRYPTO", "US", "CN")
    assert get_args(Environment) == ("platform_sim", "exchange_test", "live")
    assert get_args(RunStatus) == ("draft", "active", "paused", "stopped", "error")
    assert SubscriptionCreate(release_id="r").model_dump() == {"release_id": "r"}
    assert AccountLink().model_dump() == {"manual_account_id": None}
    store = StrategyRuntimeStore(None, tmp_path / "runtime.db")
    assert StrategyRuntimeScheduler(store).store is store
    routes = {route.name: route for route in runtime_router(store).routes}
    assert get_type_hints(routes["create_release"].endpoint)["body"] is ReleaseCreate
    assert get_type_hints(routes["create_run"].endpoint)["body"] is RunCreate
    now = datetime(2024, 1, 1, tzinfo=UTC)
    monkeypatch.setattr(runtime, "_now", lambda: now)
    assert release(store)["created_at"] == now.isoformat()


def test_runtime_rollback_and_close(tmp_path):
    store = StrategyRuntimeStore(None, tmp_path / "runtime.db")
    version = release(store)
    with pytest.raises(RuntimeError, match="abort"):
        with store._connect() as db:
            assert db.execute("PRAGMA foreign_keys").fetchone()[0] == 1
            db.execute("UPDATE strategy_releases SET name='changed'")
            raise RuntimeError("abort")
    with pytest.raises(sqlite3.ProgrammingError):
        db.execute("SELECT 1")
    assert store.list_releases("alice")[0]["name"] == version["name"]


@pytest.mark.parametrize("mode", ["legacy", "browser"])
def test_list_runs_six_queries_for_100_runs(tmp_path, monkeypatch, mode):
    monkeypatch.setenv("ATLAS_COMPUTE_MODE", mode)
    store = StrategyRuntimeStore(None, tmp_path / "runtime.db")
    request = RunCreate(
        release_id=release(store)["id"], market="US", symbol="AAPL", initial_cash="1000"
    )
    connect = store._connect
    statements = []

    @contextmanager
    def traced():
        with connect() as db:
            db.set_trace_callback(statements.append)
            yield db

    monkeypatch.setattr(store, "_connect", traced)
    ids = set()
    for size in (1, 100):
        for _ in range(size - len(ids)):
            ids.add(store.create_run("alice", request)["id"])
        statements.clear()
        runs = store.list_runs("alice")
        assert len(runs) == size
        assert {run["id"] for run in runs} == ids
        assert len(statements) == 6
