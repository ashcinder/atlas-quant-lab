from __future__ import annotations

import os
import threading

from app import browser_runtime
from app.compute_mode import browser_compute_enabled

from .common import _now
from .store import StrategyRuntimeStore


class StrategyRuntimeScheduler:
    def __init__(self, store: StrategyRuntimeStore, interval_seconds: int = 10):
        self.store = store
        self.interval_seconds = interval_seconds
        self.stop_event = threading.Event()
        self.thread: threading.Thread | None = None

    def _run_once(self):
        from app.demo_credentials import owners

        account_owners = set(owners())
        if os.getenv("ATLAS_TRADING_OWNER_ID"):
            account_owners.add(os.environ["ATLAS_TRADING_OWNER_ID"])
        for owner in account_owners:
            try:
                accounts = self.store.list_accounts(owner)
            except Exception:
                continue
            for account in accounts:
                if account["environment"] != "platform_sim":
                    try:
                        self.store.sync_account(owner, account["id"])
                    except Exception:
                        continue
        with self.store._connect() as connection:
            rows = connection.execute(
                "SELECT owner_id,id,status FROM strategy_runs WHERE status='active' "
                "OR (status IN ('paused','stopped','error') AND CAST(quantity AS REAL)>0)"
            ).fetchall()
        for row in rows:
            try:
                if browser_compute_enabled():
                    run, release = browser_runtime.authorized_run(
                        self.store, row["owner_id"], row["id"]
                    )
                    if (
                        float(run["demand_until"]) <= _now().timestamp()
                        or browser_runtime.location(release, row["owner_id"]) == "browser"
                    ):
                        continue
                if row["status"] == "active":
                    self.store.tick(row["owner_id"], row["id"])
                    from app.demo_execution import execute_demo_signal

                    execute_demo_signal(self.store, row["owner_id"], row["id"])
                else:
                    self.store.mark_position(row["owner_id"], row["id"])
            except Exception:
                continue

    def _loop(self):
        while not self.stop_event.wait(self.interval_seconds):
            self._run_once()

    def start(self):
        # Resume from current data, without manufacturing fills while offline.
        # Existing exchange orders are reconciled independently.
        with self.store._connect() as connection:
            connection.execute("UPDATE strategy_runs SET needs_reanchor='1' WHERE status='active'")
        self.stop_event.clear()
        self.thread = threading.Thread(target=self._loop, name="strategy-runtime", daemon=True)
        self.thread.start()

    def stop(self):
        self.stop_event.set()
        if self.thread:
            self.thread.join(timeout=3)
