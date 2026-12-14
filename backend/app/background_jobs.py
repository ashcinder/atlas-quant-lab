"""Single-process job lifecycle. SQLite owns state; workers own their quota until exit."""

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from threading import Event, Lock, Timer
from time import monotonic
from uuid import uuid4

from fastapi import HTTPException

from app.database import transaction
from app.work_limits import WorkLimits

INTERRUPTED = "服务重启导致任务中断，请重新提交"


class JobCancelled(RuntimeError):
    pass


class JobCoordinator:
    table: str
    queued: str
    started: str
    failure: str
    unavailable: str
    single = False

    def __init__(
        self,
        path: Path,
        workers: int,
        timeout: float,
        limits: WorkLimits,
    ):
        self.path = path
        self.timeout = timeout
        self.limits = limits
        self.lock = Lock()
        self.cancel_events: dict[str, Event] = {}
        self.executor = ThreadPoolExecutor(max_workers=workers, thread_name_prefix=self.table)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._connect() as db:
            self._initialize(db)
            db.execute(
                f"UPDATE {self.table} SET status='failed', message=?, error=?, updated_at=? "
                "WHERE status IN ('queued','running')",
                (INTERRUPTED, INTERRUPTED, datetime.now(UTC).isoformat()),
            )

    def _connect(self):
        return transaction(self.path, timeout=20)

    def _initialize(self, db):
        raise NotImplementedError

    def _update(self, key, **values):
        # Only internal column names. A timeout/restart must win over a late result.
        values["updated_at"] = datetime.now(UTC).isoformat()
        fields = ", ".join(f"{name}=?" for name in values)
        with self._connect() as db:
            return db.execute(
                f"UPDATE {self.table} SET {fields} WHERE id=? AND status IN ('queued','running')",
                (*values.values(), key),
            ).rowcount

    def _new_id(self):
        return str(uuid4())

    def _complete(self, key, owner, result):
        raise NotImplementedError

    def _submit(self, owner: str, execute: Callable, **extra) -> str:
        key = self._new_id()
        now = datetime.now(UTC).isoformat()
        event = Event()
        with self.lock:
            if self.single and self.cancel_events:
                raise HTTPException(429, "已有长区间回测正在运行，请稍后重试")
            self.limits.acquire(owner)
            try:
                row = dict(
                    id=key,
                    owner_id=owner,
                    status="queued",
                    progress=0,
                    message=self.queued,
                    created_at=now,
                    updated_at=now,
                    **extra,
                )
                with self._connect() as db:
                    db.execute(
                        f"INSERT INTO {self.table} ({','.join(row)}) "
                        f"VALUES ({','.join('?' for _ in row)})",
                        tuple(row.values()),
                    )
                self.cancel_events[key] = event
                self.executor.submit(self._run, key, owner, event, execute)
            except BaseException as exc:
                self.limits.release(owner)
                if self.cancel_events.pop(key, None) is not None:
                    self._fail(key, self.unavailable)
                if not isinstance(exc, Exception):
                    raise
                raise HTTPException(503, self.unavailable) from None
        return key

    def _fail(self, key, error):
        self._update(key, status="failed", message=error, error=error)

    def _timeout(self, key, event):
        with self.lock:
            if key in self.cancel_events:
                self._fail(key, "任务执行超时，请缩小范围后重新提交")
                event.set()

    def _cancel(self, key):
        with self.lock:
            if event := self.cancel_events.get(key):
                event.set()
                self._update(key, message="正在取消")

    def _run(self, key, owner, event, execute):
        timer = Timer(self.timeout, self._timeout, (key, event))
        timer.daemon = True
        try:
            if not self._update(key, status="running", progress=0.01, message=self.started):
                return
            timer.start()
            if event.is_set():
                raise JobCancelled()
            result = execute(key, event)
            with self.lock:
                if event.is_set():
                    raise JobCancelled()
                self._complete(key, owner, result)
        except JobCancelled:
            self._update(key, status="cancelled", message="任务已取消")
        except HTTPException as exc:
            self._fail(key, exc.detail if exc.status_code < 500 else self.failure)
        except Exception:
            if event.is_set():
                self._update(key, status="cancelled", message="任务已取消")
            else:
                self._fail(key, self.failure)
        finally:
            timer.cancel()
            with self.lock:
                self.cancel_events.pop(key, None)
                self.limits.release(owner)

    def shutdown(self):
        self.executor.shutdown(wait=False, cancel_futures=False)


class CachedJobs(JobCoordinator):
    """Keep serialized responses in completion order, independently of SQLite metadata."""

    table = "native_backtest_jobs"
    single = True

    def _new_id(self):
        return uuid4().hex

    def __init__(self, path, ttl, limit, max_bytes, timeout, limits):
        self.ttl, self.limit, self.max_bytes = ttl, limit, max_bytes
        self.completed = {}
        self.size = 0
        self.timer = None
        super().__init__(path, 1, timeout, limits)

    @property
    def running(self):
        return next(iter(self.cancel_events), None)

    def _initialize(self, db):
        db.execute("""
            CREATE TABLE IF NOT EXISTS native_backtest_jobs (
                id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, status TEXT NOT NULL,
                progress REAL NOT NULL, message TEXT NOT NULL, error TEXT,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            )
        """)

    def _complete(self, key, owner, data):
        if len(data) > self.max_bytes:
            raise HTTPException(413, "报告超出后台缓存上限，请缩短回测区间")
        if self._update(key, status="completed", progress=1.0, message="回测完成"):
            self.completed[key] = (owner, monotonic() + self.ttl, data)
            self.size += len(data)
            self._prune()

    def _prune(self):
        while self.completed:
            key = next(iter(self.completed))
            _, deadline, data = self.completed[key]
            remaining = deadline - monotonic()
            if remaining > 0 and len(self.completed) <= self.limit and self.size <= self.max_bytes:
                if self.timer is None:
                    self.timer = Timer(remaining, self._expire)
                    self.timer.daemon = True
                    self.timer.start()
                break
            self.size -= len(data)
            del self.completed[key]

    def _expire(self):
        with self.lock:
            self.timer = None
            self._prune()
