from __future__ import annotations

import json
from decimal import Decimal
from typing import Any

from fastapi import HTTPException

from app import browser_runtime
from app.compute_mode import browser_compute_enabled

from .common import _now


class RunViews:
    @staticmethod
    def _behavior_check(
        row: dict[str, Any], curve: list[dict[str, Any]], valuation_complete: bool | None
    ) -> dict[str, Any]:
        limit_bps = row.get("behavior_position_limit_bps")
        base = {
            "rule_version": "position_limit_v1",
            "limit_bps": limit_bps,
            "period_start": None,
            "period_end": None,
            "snapshot_count": len(curve),
            "latest_ratio": None,
            "peak_ratio": None,
            "deviation_count": 0,
            "first_deviation_at": None,
            "points": [],
        }
        if limit_bps is None:
            return {**base, "status": "not_enabled", "reason": "未配置仓位约束监测"}
        if not curve:
            return {**base, "status": "insufficient_data", "reason": "没有已记录的估值快照"}
        ratios: list[tuple[int, Decimal]] = []
        try:
            for point in curve:
                equity = Decimal(str(point["equity"]))
                position_value = Decimal(str(point["position_value"]))
                if (
                    not equity.is_finite()
                    or not position_value.is_finite()
                    or equity <= 0
                    or position_value < 0
                ):
                    raise ValueError
                ratios.append((int(point["bar_time"]), position_value / equity))
        except (KeyError, TypeError, ValueError, ArithmeticError):
            return {**base, "status": "insufficient_data", "reason": "估值快照包含无效仓位或权益"}
        if not valuation_complete:
            return {**base, "status": "insufficient_data", "reason": "估值不完整，无法判定仓位约束"}
        limit = Decimal(limit_bps) / Decimal(10_000)
        deviations = [(timestamp, ratio) for timestamp, ratio in ratios if ratio > limit]
        points = [{"time": timestamp, "ratio": format(ratio, "f")} for timestamp, ratio in ratios]
        return {
            **base,
            "period_start": ratios[0][0],
            "period_end": ratios[-1][0],
            "latest_ratio": format(ratios[-1][1], "f"),
            "peak_ratio": format(max(ratio for _, ratio in ratios), "f"),
            "deviation_count": len(deviations),
            "first_deviation_at": deviations[0][0] if deviations else None,
            "points": points,
            "status": "deviation" if deviations else "normal",
            "reason": None,
        }

    @staticmethod
    def _run_views(connection, rows):
        if not rows:
            return []
        # One bound JSON array per relation, independent of SQLite's variable limit.
        ids = (json.dumps([row["id"] for row in rows]),)
        releases = {
            r["id"]: r
            for r in connection.execute(
                """SELECT id,owner_id,name,version,content_hash,snapshot FROM strategy_releases
               WHERE id IN (SELECT value FROM json_each(?))""",
                (json.dumps(list({r["release_id"] for r in rows})),),
            )
        }
        accounts = {
            r["id"]: r
            for r in connection.execute(
                "SELECT id,name,currency FROM strategy_accounts "
                "WHERE id IN (SELECT value FROM json_each(?))",
                (json.dumps(list({r["account_id"] for r in rows})),),
            )
        }
        equity = {
            r["run_id"]: r
            for r in connection.execute(
                """SELECT e.run_id,e.equity,e.return_rate,e.mark_price,e.position_value,e.bar_time
               FROM json_each(?) ids JOIN strategy_equity e ON e.rowid=(
                   SELECT rowid FROM strategy_equity WHERE run_id=ids.value
                   ORDER BY bar_time DESC LIMIT 1)""",
                ids,
            )
        }
        signals = {}
        for record in connection.execute(
            """SELECT s.run_id,s.id,s.side,s.quantity,s.reference_price,s.reason
               FROM json_each(?) ids JOIN strategy_signals s ON s.rowid=(
                   SELECT rowid FROM strategy_signals WHERE run_id=ids.value
                   AND status IN ('recommendation','partially_filled')
                   ORDER BY bar_time DESC LIMIT 1)""",
            ids,
        ):
            signal = dict(record)
            signals[signal.pop("run_id")] = signal
        bases = {r["id"]: r["symbol"].split("-")[0] for r in rows}
        incomplete = {
            r["run_id"]
            for r in connection.execute(
                """SELECT DISTINCT run_id,fee_currency FROM strategy_external_fills
               WHERE run_id IN (SELECT value FROM json_each(?))
               AND fee<>'0' AND fee_currency<>'USDT'""",
                ids,
            )
            if r["fee_currency"] != bases[r["run_id"]]
        }
        return [
            RunViews._run_view(
                row,
                releases[row["release_id"]],
                accounts.get(row["account_id"]),
                equity.get(row["id"]),
                signals.get(row["id"]),
                row["id"] in incomplete,
            )
            for row in rows
        ]

    @staticmethod
    def _run_view(row, release, account, last, recommendation, incomplete_fee):
        result = dict(row)
        result.update(
            strategy_name=release["name"],
            strategy_version=release["version"],
            strategy_hash=release["content_hash"],
            execution_mode=json.loads(release["snapshot"]).get("execution_mode", "candles"),
            account_name=account["name"] if account else "",
            currency=account["currency"] if account else None,
            recommendation=dict(recommendation)
            if recommendation and row["status"] == "active"
            else None,
        )
        for key in ("lease_until", "owner_id"):
            result.pop(key, None)
        result["equity"] = last["equity"] if last else result["initial_cash"]
        result["return_rate"] = last["return_rate"] if last else "0.00000000"
        result["mark_price"] = last["mark_price"] if last else None
        result["position_value"] = last["position_value"] if last else "0.00000000"
        result["valuation_at"] = last["bar_time"] if last else None
        snapshot_valid = last is not None
        if last is not None:
            try:
                equity = Decimal(str(last["equity"]))
                position_value = Decimal(str(last["position_value"]))
                snapshot_valid = (
                    equity.is_finite()
                    and position_value.is_finite()
                    and equity > 0
                    and position_value >= 0
                )
            except (ArithmeticError, TypeError, ValueError):
                snapshot_valid = False
        result["valuation_complete"] = (
            None if last is None else snapshot_valid and not bool(incomplete_fee)
        )
        if incomplete_fee:
            result["latest_error"] = "存在尚未折算的第三币种手续费，净收益和收益率暂不可完整计算"
        elif last is not None and not snapshot_valid and not result.get("latest_error"):
            result["latest_error"] = "最新估值快照无效，净收益和收益率暂不可完整计算"
        if last is None:
            result["valuation_status"] = "missing"
        elif not result["valuation_complete"]:
            result["valuation_status"] = "incomplete"
        elif row["status"] == "error" or result.get("latest_error"):
            result["valuation_status"] = "update_failed"
        else:
            result["valuation_status"] = "recorded"
        if browser_compute_enabled():
            execution_location = browser_runtime.location(release, row["owner_id"])
            result["compute"] = {
                "execution_location": execution_location,
                "proof_status": "unverified",
            }
            result["browser_connected"] = float(row["demand_until"]) > _now().timestamp()
            if execution_location == "server_private":
                browser_runtime.sanitize_run(result)
        return result

    def get_run(self, owner: str, identifier: str, detail: bool = False):
        with self._connect() as connection:
            row = connection.execute(
                "SELECT * FROM strategy_runs WHERE id=? AND owner_id=?", (identifier, owner)
            ).fetchone()
            if row is None:
                raise HTTPException(404, "运行实例不存在")
            result = self._run_views(connection, [row])[0]
            if result["execution_mode"] == "private_runner":
                result["execution_evidence"] = {
                    "level": "developer_signature",
                    "source_uploaded": False,
                    "strategy_execution_proven": False,
                    "exchange_fills_verified": False,
                    "performance_source": "platform_quote_simulation",
                }
            if detail:
                result["orders"] = [
                    dict(item)
                    for item in connection.execute(
                        "SELECT * FROM strategy_orders WHERE run_id=? "
                        "ORDER BY created_at DESC LIMIT 100",
                        (identifier,),
                    )
                ]
                result["fund_events"] = [
                    dict(item)
                    for item in connection.execute(
                        "SELECT * FROM strategy_fund_events WHERE run_id=? ORDER BY created_at",
                        (identifier,),
                    )
                ]
                result["signals"] = [
                    dict(x)
                    for x in connection.execute(
                        "SELECT * FROM strategy_signals WHERE run_id=? "
                        "ORDER BY bar_time DESC LIMIT 100",
                        (identifier,),
                    )
                ]
                simulated_fills = [
                    dict(x)
                    for x in connection.execute(
                        "SELECT * FROM strategy_fills WHERE run_id=? "
                        "ORDER BY executed_at DESC LIMIT 100",
                        (identifier,),
                    )
                ]
                external_fills = [
                    dict(x)
                    for x in connection.execute(
                        "SELECT * FROM strategy_external_fills WHERE run_id=? "
                        "ORDER BY executed_at DESC LIMIT 100",
                        (identifier,),
                    )
                ]
                result["fills"] = sorted(
                    [*simulated_fills, *external_fills],
                    key=lambda item: item["executed_at"],
                    reverse=True,
                )[:100]
                result["curve"] = [
                    dict(x)
                    for x in connection.execute(
                        "SELECT bar_time,equity,cash,position_value,mark_price,return_rate "
                        "FROM strategy_equity WHERE run_id=? ORDER BY bar_time",
                        (identifier,),
                    )
                ]
                result["behavior_check"] = self._behavior_check(
                    result, result["curve"], result["valuation_complete"]
                )
            if browser_compute_enabled():
                release = self._release_for(connection, row["release_id"])
                execution_location = browser_runtime.location(release, owner)
                result["compute"] = {
                    "execution_location": execution_location,
                    "proof_status": "unverified",
                }
                result["demand_until"] = row["demand_until"]
                result["browser_connected"] = float(row["demand_until"]) > _now().timestamp()
                if execution_location == "server_private":
                    browser_runtime.sanitize_run(result)
            return result

    def list_runs(self, owner: str, market: str | None = None, environment: str | None = None):
        sql = "SELECT * FROM strategy_runs WHERE owner_id=?"
        args: list[Any] = [owner]
        if market:
            sql += " AND market=?"
            args.append(market)
        if environment:
            sql += " AND environment=?"
            args.append(environment)
        sql += " ORDER BY updated_at DESC"
        with self._connect() as connection:
            return self._run_views(connection, connection.execute(sql, args).fetchall())
