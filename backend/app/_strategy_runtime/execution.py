from __future__ import annotations

import json
from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

import pandas as pd
from fastapi import HTTPException

from app import browser_runtime
from app.compute_mode import browser_compute_enabled
from app.data.providers import ProviderError
from app.models import CustomStrategySpec
from app.python_strategy import generate_python_targets
from app.strategies import generate_target_exposure
from app.strategies.custom import generate_custom_target
from app.strategies.schedule import contribution_schedule

from .common import _decimal, _iso, _now, _text


class Execution:
    def _targets(self, release, frame, initial_cash: Decimal, schedule_history=None):
        snapshot = json.loads(release["snapshot"])
        if release["source_kind"] == "python":
            return generate_python_targets(frame, snapshot["python_program"])
        if release["source_kind"] == "custom":
            spec = CustomStrategySpec.model_validate(snapshot["custom_strategy"])
            return generate_custom_target(frame, spec, spec.target_position)
        if release["strategy_id"] == "scheduled_dca":
            params = snapshot["params"]
            # Persisted signal dates anchor the calendar across restarts and rolling
            # provider windows. Warm-up bars never count as contributions or delay.
            history = schedule_history or [int(frame.index[-1].timestamp())]
            anchor = pd.Timestamp(min(history), unit="s", tz="UTC")
            dates = (
                pd.to_datetime(history, unit="s", utc=True)
                .union(frame.index[frame.index >= anchor])
                .sort_values()
            )
            schedule = contribution_schedule(
                dates,
                int(params["every"]),
                str(params["unit"]),
                int(params.get("start_delay", 0)),
            )
            target = pd.Series(schedule, index=dates, dtype=float).reindex(
                frame.index, fill_value=0.0
            )
            reasons = pd.Series("等待定投", index=frame.index, dtype=object)
            reasons.loc[target > 0] = "固定金额定投"
            return target, reasons
        return generate_target_exposure(frame, release["strategy_id"], snapshot["params"], 1.0)

    @staticmethod
    def _completed_frame(frame: pd.DataFrame, interval: str) -> pd.DataFrame:
        duration = {
            "15m": timedelta(minutes=15),
            "1h": timedelta(hours=1),
            "4h": timedelta(hours=4),
            "1d": timedelta(days=1),
            "1wk": timedelta(days=7),
        }[interval]
        return frame[frame.index <= pd.Timestamp.now(tz="UTC") - duration]

    def tick(self, owner: str, identifier: str, browser_signal=None):
        if browser_compute_enabled():
            browser_runtime.demand_check(self, owner, identifier, browser_signal)
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT * FROM strategy_runs WHERE id=? AND owner_id=?", (identifier, owner)
            ).fetchone()
            if row is None:
                raise HTTPException(404, "运行实例不存在")
            if row["status"] != "active":
                raise HTTPException(409, "仅活动策略可以运行")
            if row["lease_until"] > _now().timestamp():
                raise HTTPException(409, "策略正在运行")
            connection.execute(
                "UPDATE strategy_runs SET lease_until=? WHERE id=?",
                (_now().timestamp() + (135 if browser_compute_enabled() else 45), identifier),
            )
        try:
            return self._tick_locked(owner, identifier, browser_signal)
        except (ProviderError, ValueError, HTTPException) as exc:
            message = exc.detail if isinstance(exc, HTTPException) else str(exc)
            if (
                browser_compute_enabled()
                and isinstance(exc, HTTPException)
                and exc.status_code in {409, 429}
            ):
                with self._connect() as connection:
                    connection.execute(
                        "UPDATE strategy_runs SET lease_until=0 WHERE id=? AND owner_id=?",
                        (identifier, owner),
                    )
                raise
            with self._connect() as connection:
                connection.execute(
                    "UPDATE strategy_runs SET status='error',latest_error=?,"
                    "lease_until=0,updated_at=? WHERE id=? AND owner_id=?",
                    (message, _iso(), identifier, owner),
                )
            if isinstance(exc, HTTPException):
                raise
            raise HTTPException(422, message) from exc

    def _tick_locked(self, owner: str, identifier: str, browser_signal=None):
        with self._connect() as connection:
            run = connection.execute(
                "SELECT * FROM strategy_runs WHERE id=? AND owner_id=?", (identifier, owner)
            ).fetchone()
            release = self._release_for(connection, run["release_id"])
            if json.loads(release["snapshot"]).get("execution_mode") == "private_runner":
                connection.execute(
                    "UPDATE strategy_runs SET lease_until=0 WHERE id=?", (identifier,)
                )
                return self.get_run(owner, identifier, True)
            schedule_history = (
                [
                    row[0]
                    for row in connection.execute(
                        "SELECT bar_time FROM strategy_signals WHERE run_id=? ORDER BY bar_time",
                        (identifier,),
                    )
                ]
                if release["strategy_id"] == "scheduled_dca"
                else None
            )
        if json.loads(release["snapshot"]).get("execution_mode") == "quote_probe":
            from app.quote_probe import tick_probe

            return tick_probe(self, owner, identifier, release, run)
        asset_class = "crypto" if run["market"] == "CRYPTO" else "equity"
        if browser_compute_enabled():
            manifest = self.publications.lookup(
                dict(
                    symbol=run["symbol"],
                    asset_class=asset_class,
                    interval=run["interval"],
                    adjustment="auto",
                    data_source="auto",
                )
            )
            if manifest is None:
                raise HTTPException(409, "行情版本尚未发布")
            if browser_signal and browser_signal["dataset_id"] != manifest["dataset_id"]:
                raise HTTPException(409, "运行信号必须引用当前服务端登记的原币种行情版本")
            if (
                manifest["asset"]["symbol"] != run["symbol"]
                or manifest["interval"] != run["interval"]
                or manifest["asset"]["asset_class"] != asset_class
            ):
                raise HTTPException(422, "行情版本与运行标的不匹配")
            bundle = self.publications.bundle(manifest["dataset_id"])
        else:
            bundle = self.data_service.fetch(
                run["symbol"], asset_class, run["interval"], None, None, "auto", "auto", True
            )
        if bundle.source == "demo" or bundle.source.startswith("demo:"):
            raise HTTPException(422, "演示行情不能产生正式模拟成交")
        if bundle.is_stale:
            raise HTTPException(422, "行情已过期，已暂停新的模拟成交")
        frame = self._completed_frame(bundle.frame.sort_index(), run["interval"])
        if len(frame) < 40:
            raise HTTPException(422, "至少需要40根已完成K线才能运行")
        if browser_signal is not None:
            targets, reasons = browser_runtime.signal_series(
                self, release, frame, browser_signal, schedule_history
            )
        elif browser_compute_enabled():
            from dataclasses import replace

            targets, reasons = self.private_compute.targets(
                owner,
                release["id"],
                replace(bundle, frame=frame),
                _decimal(run["initial_cash"]),
                schedule_history,
            )
            targets, reasons = targets.reindex(frame.index), reasons.reindex(frame.index)
        else:
            targets, reasons = self._targets(
                release, frame, _decimal(run["initial_cash"]), schedule_history
            )
        if (
            browser_compute_enabled()
            and run["last_bar_time"] is not None
            and sum(int(stamp.timestamp()) > run["last_bar_time"] for stamp in frame.index) > 1
        ):
            with self._connect() as connection:
                connection.execute(
                    "UPDATE strategy_runs SET needs_reanchor='1' WHERE id=?", (identifier,)
                )
            run = dict(run)
            run["needs_reanchor"] = "1"
        times = [int(index.timestamp()) for index in frame.index]
        if browser_compute_enabled():
            browser_runtime.demand_check(self, owner, identifier, browser_signal)
        if run["last_bar_time"] is None or run["needs_reanchor"] == "1":
            index = len(frame) - 1
            mark = _decimal(frame.iloc[index]["close"])
            when = times[index]
            signal_id = f"sig_{uuid4().hex[:18]}"
            target = min(
                max(_decimal(targets.iloc[index]), Decimal("0")),
                _decimal(run["max_position"]),
            )
            with self._connect() as connection:
                connection.execute("BEGIN IMMEDIATE")
                latest_run = connection.execute(
                    "SELECT status,last_bar_time,needs_reanchor,demand_until "
                    "FROM strategy_runs WHERE id=?",
                    (identifier,),
                ).fetchone()
                if browser_compute_enabled():
                    if float(latest_run["demand_until"]) <= _now().timestamp():
                        raise HTTPException(409, "浏览器在线租约已过期，结果不记入运行")
                    if (
                        release["owner_id"] != owner
                        and not connection.execute(
                            "SELECT 1 FROM strategy_subscriptions WHERE "
                            "owner_id=? AND release_id=? AND status='active'",
                            (owner, release["id"]),
                        ).fetchone()
                    ):
                        raise HTTPException(403, "策略订阅授权已失效")
                if latest_run["status"] != "active" or (
                    latest_run["last_bar_time"] != run["last_bar_time"]
                    or latest_run["needs_reanchor"] != run["needs_reanchor"]
                ):
                    return self.get_run(owner, identifier, True)
                connection.execute(
                    "UPDATE strategy_signals SET status='superseded' WHERE run_id=? "
                    "AND bar_time<>? AND status IN ('queued','recommendation','partially_filled')",
                    (identifier, when),
                )
                connection.execute(
                    "INSERT OR IGNORE INTO strategy_signals "
                    "(id,owner_id,run_id,bar_time,target,reason,status,created_at) "
                    "VALUES (?,?,?,?,?,?,?,?)",
                    (
                        signal_id,
                        owner,
                        identifier,
                        when,
                        _text(target),
                        str(reasons.iloc[index]),
                        "queued",
                        _iso(),
                    ),
                )
                initial = _decimal(run["initial_cash"])
                cash = _decimal(run["cash"])
                position = _decimal(run["quantity"]) * mark
                connection.execute(
                    "INSERT OR IGNORE INTO strategy_equity VALUES (?,?,?,?,?,?,?,?,?)",
                    (
                        identifier,
                        owner,
                        when,
                        _text(cash + position),
                        _text(cash),
                        _text(position),
                        _text(mark),
                        _text((cash + position - initial) / initial),
                        _iso(),
                    ),
                )
                connection.execute(
                    "UPDATE strategy_runs SET last_bar_time=?,pending_target=?,"
                    "latest_signal=?,lease_until=0,needs_reanchor='0',updated_at=? "
                    "WHERE id=? AND owner_id=?",
                    (when, _text(target), str(reasons.iloc[index]), _iso(), identifier, owner),
                )
            return self.get_run(owner, identifier, True)
        new_indexes = [i for i, stamp in enumerate(times) if stamp > run["last_bar_time"]]
        for index in new_indexes:
            self._process_bar(owner, identifier, release, frame, targets, reasons, times, index)
        with self._connect() as connection:
            connection.execute(
                "UPDATE strategy_runs SET lease_until=0,updated_at=? WHERE id=? AND owner_id=?",
                (_iso(), identifier, owner),
            )
        return self.get_run(owner, identifier, True)

    def mark_position(self, owner: str, identifier: str):
        """Track existing positions after pause/stop, without creating signals or trades."""
        run = self.get_run(owner, identifier)
        bundle = self.data_service.fetch(
            run["symbol"],
            "crypto" if run["market"] == "CRYPTO" else "equity",
            run["interval"],
            None,
            None,
            "auto",
            "auto",
            True,
        )
        if bundle.is_stale or bundle.source.startswith("demo"):
            raise HTTPException(422, "持仓估值行情不可用，保留上次估值")
        frame = self._completed_frame(bundle.frame.sort_index(), run["interval"])
        if frame.empty:
            return
        price = _decimal(frame.iloc[-1]["close"])
        if price <= 0:
            return
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT * FROM strategy_runs WHERE id=? AND owner_id=?", (identifier, owner)
            ).fetchone()
            if row["status"] not in {"paused", "stopped", "error"}:
                return
            cash = _decimal(row["cash"])
            position = _decimal(row["quantity"]) * price
            initial = _decimal(row["initial_cash"])
            stamp = int(frame.index[-1].timestamp())
            connection.execute(
                "INSERT OR REPLACE INTO strategy_equity VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    identifier,
                    owner,
                    stamp,
                    _text(cash + position),
                    _text(cash),
                    _text(position),
                    _text(price),
                    _text((cash + position - initial) / initial),
                    _iso(),
                ),
            )
