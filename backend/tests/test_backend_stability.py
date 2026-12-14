import asyncio
import json
import sqlite3
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event

import httpx
import pytest
from fastapi.testclient import TestClient
from starlette.requests import Request

from app import main
from app.compute_objects import ComputeObjects
from app.research import ResearchService
from app.storage import RunStore
from tests.test_browser_compute import register
from tests.test_strategy_studio import create_private_agent, package_bytes


@pytest.mark.parametrize("kind", ["inline", "object", "queued"])
def test_research_result_storage(tmp_path, monkeypatch, kind):
    monkeypatch.setenv("ATLAS_OBJECT_ROOT", str(tmp_path / "objects"))
    service = ResearchService(None, tmp_path / "research.db")
    stamp = "2026-01-01T00:00:00Z"
    result = dict(job_id="job", symbol="TEST", interval="1d", objective="return",
                  data_source="fixture", tested_combinations=0, candidates=[],
                  walk_forward=[], summary={}, warnings=[], created_at=stamp)
    saved = result
    if kind == "object":
        saved = {"_object_sha256": ComputeObjects().put("private", result)}
    queued = kind == "queued"
    with service._connect() as db:
        db.execute(
            """INSERT INTO research_jobs
               (id, owner_id, request_json, result_json, status, progress, message,
                created_at, updated_at) VALUES ('job','alice','{}',?,?,?,'',?,?)""",
            (None if queued else json.dumps(saved), "queued" if queued else "completed",
             int(not queued), stamp, stamp),
        )
    with pytest.raises(KeyError):
        service.get("bob", "job")
    job = service.get("alice", "job")
    if queued:
        assert job.status == "queued" and job.result is None
    else:
        assert job.result.model_dump(mode="json") == result
    service.shutdown()


def test_store_transaction_closes_and_rolls_back(tmp_path):
    store = RunStore(tmp_path / "runs.db")
    with store._connect() as db:
        db.execute("CREATE TABLE probe(value INTEGER)")
        db.execute("INSERT INTO probe VALUES (1)")
    with pytest.raises(sqlite3.ProgrammingError):
        db.execute("SELECT 1")
    with pytest.raises(ValueError), store._connect() as failed:
        failed.execute("INSERT INTO probe VALUES (2)")
        raise ValueError
    with pytest.raises(sqlite3.ProgrammingError):
        failed.execute("SELECT 1")
    with store._connect() as check:
        assert check.execute("SELECT sum(value) FROM probe").fetchone()[0] == 1


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX file descriptor limits")
def test_runtime_queries_under_low_fd_limit(tmp_path):
    script = """
import gc, os, resource, sys
from pathlib import Path
from app.strategy_runtime import StrategyRuntimeStore

store = StrategyRuntimeStore(None, Path(sys.argv[1]))
resource.setrlimit(resource.RLIMIT_NOFILE, (64, resource.getrlimit(resource.RLIMIT_NOFILE)[1]))
def count():
    total = 0
    for fd in range(64):
        try:
            os.fstat(fd)
        except OSError:
            continue
        total += 1
    return total
gc.collect()
gc.disable()
before = count()
for _ in range(200):
    assert store.list_runs("fixture") == []
assert count() == before
"""
    subprocess.run([sys.executable, "-c", script, str(tmp_path / "runtime.db")],
                   check=True, timeout=30, cwd=Path(__file__).resolve().parents[1])


@pytest.fixture
def client():
    with register() as session:
        yield session


def test_package_route(client, tmp_path, monkeypatch):
    studio, created = create_private_agent(tmp_path)
    monkeypatch.setattr(main, "strategy_studio_store", studio)
    url = f"/api/v1/quantjudge/agents/{created['agent']['id']}/packages"
    files = {"file": ("test.qstrategy", package_bytes())}
    assert client.post(url, files=files, headers={"Origin": "https://bad.test"}).status_code == 403
    assert client.post(url, json={}).status_code == 415
    assert client.post(url, files=files).status_code == 401
    headers = {"X-Developer-Token": created["developer_token"]}
    assert client.post(url, files=files, headers=headers).status_code == 201


def test_oversized_package_stops_before_parsing(client, monkeypatch):
    def unexpected(*args, **kwargs):
        pytest.fail("multipart parser was reached")

    monkeypatch.setattr(Request, "form", unexpected)

    async def chunks():
        for _ in range(12):
            yield b"x" * (1024 * 1024)

        pytest.fail("body was consumed beyond the upload limit")

    async def send():
        transport = httpx.ASGITransport(app=main.app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://testserver", cookies=client.cookies
        ) as session:
            return await session.post(
                "/api/v1/quantjudge/agents/test/packages", content=chunks(),
                headers={"Content-Type": "multipart/form-data; boundary=fixture"},
            )

    response = asyncio.run(send())
    assert response.status_code == 413


def test_health_during_slow_proof(client: TestClient, monkeypatch):
    entered, release = Event(), Event()

    def slow_verify(*args):
        entered.set()
        if not release.wait(5):
            raise AssertionError("event loop blocked")
        raise main.ZkProofError("fixture")

    store = main.zk_proof_store
    monkeypatch.setattr(store, "_assert_token", lambda *args: {})
    monkeypatch.setattr(store, "_profile", lambda *args: {"image_id": "fixture"})
    monkeypatch.setattr(store.verifier, "verify", slow_verify)
    with ThreadPoolExecutor(max_workers=2) as pool:
        upload = pool.submit(
            client.post, "/api/v1/quantjudge/agents/test/zk-proofs?proof_profile=test",
            files={"file": ("receipt.bin", b"fixture")},
        )
        try:
            assert entered.wait(3)
            health = pool.submit(client.get, "/api/health").result(timeout=1)
            assert health.status_code == 200
            assert not upload.done()
        finally:
            release.set()
        assert upload.result(timeout=3).status_code == 422
