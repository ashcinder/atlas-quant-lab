import asyncio
import json
import re
import subprocess
from pathlib import Path
from threading import Event
from time import monotonic, sleep
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pydantic import BaseModel

from app import main
from app.backtest import native
from app.compute_objects import ComputeObjects
from app.storage import RunStore
from app.work_limits import WorkLimits

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize("failure", [
    subprocess.TimeoutExpired("/internal", 60), FileNotFoundError("/internal"),
    (1, "/internal"), (0, "/internal"), (0, "{}"), (0, '{"bars":[{}]}'),
    (0, '{"bars":"bad"}'), (0, "null"),
])
def test_bundle_errors_are_sanitized(monkeypatch, failure):
    def fail(*args, **kwargs):
        if isinstance(failure, Exception):
            raise failure
        return SimpleNamespace(returncode=failure[0], stdout=failure[1])

    monkeypatch.setattr(native.subprocess, "run", fail)
    with pytest.raises(ValueError, match="RQAlpha") as error:
        native.load_bundle_bars({})
    assert "/internal" not in str(error.value)


class Report(BaseModel):
    value: str = "ok"


@pytest.fixture
def jobs(monkeypatch):
    monkeypatch.setattr(native, "work_limits", WorkLimits())
    registry = native.NativeJobs(limit=2, max_bytes=512)
    yield registry
    registry.executor.shutdown()
    if registry.timer:
        registry.timer.cancel()


def finish(jobs, execute=Report):
    key = jobs.submit("a", execute)
    jobs.executor.submit(lambda: None).result(timeout=3)
    native.work_limits.acquire("a")
    native.work_limits.release("a")
    return key


def test_job_quota_and_execution_failure(jobs):
    release = Event()
    native.work_limits.acquire("a")
    with pytest.raises(HTTPException) as error:
        jobs.submit("a", Report)
    assert error.value.status_code == 429
    native.work_limits.release("a")

    def slow():
        release.wait(3)
        raise RuntimeError("private")

    key = jobs.submit("a", slow)
    try:
        assert jobs.get(key, "a") == {"status": "running"}
        with pytest.raises(HTTPException):
            native.work_limits.acquire("a")
    finally:
        release.set()
    jobs.executor.submit(lambda: None).result(timeout=3)
    assert json.loads(jobs.get(key, "a").body)["status"] == "failed"
    assert b"private" not in jobs.get(key, "a").body
    finish(jobs)


def test_job_submit_failure_releases_quota(jobs):
    jobs.executor.shutdown()
    with pytest.raises(HTTPException) as error:
        jobs.submit("a", Report)
    assert error.value.status_code == 503
    assert jobs.running is None
    native.work_limits.acquire("a")
    native.work_limits.release("a")


def test_job_capacity_and_ownership(jobs):
    keys = [finish(jobs) for _ in range(3)]
    assert list(jobs.completed) == keys[1:]
    with pytest.raises(HTTPException) as error:
        jobs.get(keys[-1], "other")
    assert error.value.status_code == 404
    last = finish(jobs, lambda: Report(value="x" * 450))
    assert list(jobs.completed) == [last]
    assert jobs.size == len(jobs.get(last, "a").body) <= jobs.max_bytes
    assert json.loads(jobs.get(last, "a").body)["result"]["value"] == "x" * 450


def test_job_active_expiration(jobs):
    jobs.ttl = 0.1
    finish(jobs)
    deadline = monotonic() + 3
    while jobs.completed and monotonic() < deadline:
        sleep(0.01)
    assert not jobs.completed and jobs.size == 0


@pytest.mark.parametrize("path,mib", [
    ("/api/v1/compute/runs", 256), ("/api/v1/backtests/native", 32),
    ("/api/v1/backtests/native-jobs", 32),
])
def test_upload_budget(path, mib):
    assert main.BODY_LIMITS[path] == mib * 1024**2
    for name in ("nginx.conf", "release/nginx-tls.conf.template"):
        config = (ROOT / "deploy" / name).read_text()
        assert "client_max_body_size 4000000;" in config
        for match in re.finditer(r"location (=|~) (\S+) \{([^}]+)\}", config):
            operator, pattern, block = match.groups()
            if (pattern == path if operator == "=" else re.match(pattern, path)):
                assert f"client_max_body_size {mib}m;" in block
                assert "proxy_http_version 1.1;" in config
                assert "proxy_request_buffering off;" in block
                assert "proxy_buffering off;" in block
                if "native" in path:
                    assert "proxy_read_timeout 750s;" in block
                break
        else:
            pytest.fail(f"{path} missing from {name}")


def test_streaming_body_budget():
    async def chunks():
        yield b"ab"
        yield b"cd"
        yield b"e"
        pytest.fail("read too far")

    request = SimpleNamespace(stream=chunks)
    assert asyncio.run(main._limited_body(request, 4)) is None

    async def exact():
        yield b"ab"
        yield b"cd"

    assert asyncio.run(main._limited_body(SimpleNamespace(stream=exact), 4)) == b"abcd"


def test_list_projects_legacy_and_indexed_reports(tmp_path, monkeypatch):
    store = RunStore(tmp_path / "state.db")
    objects = ComputeObjects(tmp_path / "objects")
    request = dict(strategy_id="dca", symbol="TEST", lab_snapshot={"name": "draft"},
                   plan="x" * 100_000)
    report = dict(run_id="old", created_at="2026-01-01T00:00:00Z",
                  metrics={"total_return": 0.25}, equity=["heavy" * 100_000])
    store.save("a", "single", request, report, lab_strategy_id="draft")
    compute = {"proof_status": "unverified"}
    newer = {**report, "run_id": "new", "created_at": "2026-01-02T00:00:00Z",
             "metrics": {"max_drawdown": -0.1}, "compute": compute}
    store.save_computed("a", "single", request, newer, objects, lab_strategy_id="draft")
    original = json.loads

    def small_only(value, *args, **kwargs):
        assert len(value) < 500
        return original(value, *args, **kwargs)

    monkeypatch.setattr(json, "loads", small_only)
    new, old = store.list("a")
    assert new.id == "new" and new.compute == compute and new.max_drawdown == -0.1
    assert old.id == "old" and old.total_return == 0.25 and old.max_drawdown is None
    assert old.compute is None and new.total_return is None
    assert store.list_lab("a", "draft") == [
        {**item.model_dump(), "name": "draft"} for item in (new, old)
    ]


def test_existing_summary_columns_skip_report_parsing(tmp_path):
    path = tmp_path / "summary.db"
    store = RunStore(path)
    with store._connect() as db:
        for column in ("total_return REAL", "max_drawdown REAL", "compute_json TEXT"):
            db.execute(f"ALTER TABLE backtest_runs ADD COLUMN {column}")
        # Invalid JSON makes even an accidental SQLite json_extract fail.
        db.execute("""INSERT INTO backtest_runs
                      (id,owner_id,mode,strategy_id,symbol,created_at,request_json,result_json,
                       total_return,max_drawdown,compute_json)
                      VALUES ('run','a','single','dca','TEST','2026-01-01T00:00:00Z','{}',
                              'unreadable',0,-0.25,'{"proof_status":"unverified"}')""")
    summary = RunStore(path).list("a")[0]
    assert summary.total_return == 0 and summary.max_drawdown == -0.25
    assert summary.compute == {"proof_status": "unverified"}
