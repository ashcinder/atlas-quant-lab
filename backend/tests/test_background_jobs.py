import json
from threading import Event
from time import monotonic, sleep
from unittest.mock import Mock

import pytest
from fastapi import HTTPException

from app import research
from app.backtest.native import NativeJobs
from app.database import transaction
from app.models import ResearchExperiment, ResearchRequest, ResearchResult
from app.research import ResearchService
from app.work_limits import work_limits

STAMP = "2026-01-01T00:00:00Z"
REQUEST = ResearchRequest(
    symbol="BTC-USD",
    asset_class="crypto",
    experiments=[ResearchExperiment(strategy_id="sma_cross")],
)


@pytest.fixture
def services(tmp_path):
    path = tmp_path / "jobs.db"
    jobs = NativeJobs(path=path)
    service = ResearchService(Mock(), path)
    yield jobs, service
    for runtime in (jobs, service):
        runtime.executor.shutdown()
        assert not runtime.cancel_events
    if jobs.timer:
        jobs.timer.cancel()
    work_limits.acquire("alice")
    work_limits.release("alice")


def test_recovery(services):
    jobs, service = services
    with transaction(jobs.path) as db:
        for status in ("queued", "running"):
            values = (status, "alice", status, STAMP, STAMP)
            db.execute(
                """INSERT INTO research_jobs
                (id,owner_id,status,created_at,updated_at,request_json,progress,message)
                VALUES (?,?,?,?,?,'{}',0,'old')""",
                values,
            )
            db.execute(
                """INSERT INTO native_backtest_jobs
                (id,owner_id,status,created_at,updated_at,progress,message)
                VALUES (?,?,?,?,?,0,'old')""",
                values,
            )
    restarted = NativeJobs(path=jobs.path)
    recovered = ResearchService(None, service.path)
    for key in ("queued", "running"):
        job = recovered.get("alice", key)
        assert job.status == "failed" and "重启" in job.message == job.error
        assert json.loads(restarted.get(key, "alice").body) == {
            "status": "failed",
            "error": job.error,
        }
        with pytest.raises(KeyError):
            recovered.get("bob", key)
        with pytest.raises(HTTPException) as error:
            restarted.get(key, "bob")
        assert error.value.status_code == 404


@pytest.mark.parametrize("kind", ["research", "native"])
def test_rejected_submission(services, kind):
    jobs, service = services
    runtime = jobs if kind == "native" else service
    runtime.executor.shutdown()
    with pytest.raises(HTTPException) as error:
        runtime.submit("alice", dict if kind == "native" else REQUEST)
    assert error.value.status_code == 503
    with transaction(runtime.path) as db:
        row = db.execute(f"SELECT * FROM {runtime.table}").fetchone()
        assert row["status"] == "failed" and row["error"] == error.value.detail


@pytest.mark.parametrize("outcome", ["cancel", "success", "error", "timeout"])
def test_research_lifecycle(services, monkeypatch, outcome):
    jobs, service = services
    entered, release = Event(), Event()

    def run(key, request, bundle, event, report):
        report(0.5, "half")
        entered.set()
        assert release.wait(5)
        if outcome == "error":
            raise RuntimeError("secret")
        return ResearchResult(
            job_id=key,
            symbol="TEST",
            interval="1d",
            objective="return",
            data_source="fixture",
            tested_combinations=0,
            candidates=[],
            walk_forward=[],
            summary={},
            warnings=[],
            created_at=STAMP,
        )

    monkeypatch.setattr(research, "run_research", run)
    if outcome == "timeout":
        service.timeout = 0.2
    key = service.submit("alice", REQUEST).id
    try:
        assert entered.wait(3)
        assert service.get("alice", key).progress == 0.5
        with pytest.raises(KeyError):
            service.cancel("bob", key)
        if outcome == "cancel":
            assert service.cancel("alice", key).message == "正在取消"
        if outcome == "timeout":
            assert service.cancel_events[key].wait(3)
        with pytest.raises(HTTPException) as error:
            jobs.submit("alice", dict)
        assert error.value.status_code == 429
    finally:
        release.set()
        service.executor.shutdown()
    job = service.get("alice", key)
    assert job.status == {"success": "completed", "cancel": "cancelled"}.get(outcome, "failed")
    assert (job.result is not None) == (outcome == "success")
    assert "secret" not in job.model_dump_json()
    if outcome == "timeout":
        assert "超时" in job.error


def test_native_timeout_and_late_result(services):
    jobs, _ = services
    jobs.timeout = 0.05
    release = Event()
    key = jobs.submit("alice", lambda: release.wait(5))
    try:
        assert jobs.cancel_events[key].wait(3)
        with pytest.raises(HTTPException):
            work_limits.acquire("alice")
    finally:
        release.set()
        jobs.executor.shutdown()
    assert "超时" in json.loads(jobs.get(key, "alice").body)["error"]
    assert not jobs.completed


def test_native_cache_and_restart(services):
    jobs, _ = services
    assert (jobs.ttl, jobs.limit, jobs.max_bytes) == (900, 24, 256 * 1024**2)
    jobs.limit, jobs.max_bytes, jobs.ttl = 2, 128, 0.5

    def finish(size):
        key = jobs.submit("alice", lambda: "a" * size)
        jobs.executor.submit(lambda: None).result(3)
        return key

    keys = [finish(1) for _ in range(3)]
    assert list(jobs.completed) == keys[1:]
    key = finish(70)
    assert list(jobs.completed) == [key]
    assert json.loads(jobs.get(key, "alice").body)["result"] == "a" * 70
    with pytest.raises(HTTPException) as error:
        NativeJobs(path=jobs.path).get(key, "alice")
    assert error.value.status_code == 404 and "重启" in error.value.detail
    assert json.loads(jobs.get(finish(150), "alice").body)["status"] == "failed"
    deadline = monotonic() + 3
    while jobs.completed and monotonic() < deadline:
        sleep(0.01)
    assert jobs.size == 0 and not jobs.completed


def test_native_http_contract(services, monkeypatch):
    from types import SimpleNamespace

    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.backtest import native

    jobs, _ = services
    release = Event()

    def run(body, publications):
        assert release.wait(5)
        return {"symbol": body.symbol}

    monkeypatch.setattr(native, "NativeJobs", lambda: jobs)
    monkeypatch.setattr(native, "run_native", run)
    monkeypatch.setattr(native, "validate_native", lambda body: None)
    app = FastAPI()

    @app.middleware("http")
    async def owner(request, call_next):
        request.state.user = SimpleNamespace(id=request.headers.get("owner", "alice"))
        return await call_next(request)

    app.include_router(native.native_router(None, None))
    base = "/api/v1/backtests/native-jobs"
    with TestClient(app) as client:
        try:
            response = client.post(base, json={"persist": False})
            assert response.status_code == 202 and list(response.json()) == ["job_id"]
            url = base + "/" + response.json()["job_id"]
            assert client.get(url).json() == {"status": "running"}
            assert client.get(url, headers={"owner": "bob"}).status_code == 404
            assert client.post(base, json={}).status_code == 429
        finally:
            release.set()
            jobs.executor.shutdown()
        assert client.get(url).json() == {"status": "completed", "result": {"symbol": "BTC-USD"}}
        assert client.get(url, headers={"owner": "bob"}).status_code == 404
