from __future__ import annotations

import json
from decimal import Decimal
from typing import Any

from .common import _decimal, _text


class Ledger:
    def ledger(
        self,
        owner: str,
        market: str | None,
        environment: str | None,
        run_id: str | None,
        account_id: str | None,
        release_id: str | None,
        date_from: str | None,
        date_to: str | None,
        limit: int,
        offset: int,
    ):
        sql = """SELECT * FROM (
                 SELECT f.id,f.owner_id,f.run_id,f.signal_id,f.side,f.quantity,f.price,
                        f.fee,f.fee_currency,f.realized_pnl,f.environment,f.executed_at,
                        f.external_trade_id,r.symbol,r.market,r.account_id,r.release_id,
                        s.name AS strategy_name,s.version AS strategy_version,
                        'sim_order_'||f.signal_id AS order_id
                 FROM strategy_fills f JOIN strategy_runs r ON r.id=f.run_id
                 JOIN strategy_releases s ON s.id=r.release_id
                 UNION ALL
                 SELECT f.id,f.owner_id,f.run_id,f.signal_id,f.side,f.quantity,f.price,
                        f.fee,f.fee_currency,f.realized_pnl,f.environment,f.executed_at,
                        f.external_trade_id,f.symbol,r.market,f.account_id,r.release_id,
                        s.name AS strategy_name,s.version AS strategy_version,f.order_id
                 FROM strategy_external_fills f JOIN strategy_runs r ON r.id=f.run_id
                 JOIN strategy_releases s ON s.id=r.release_id
                 UNION ALL
                 SELECT f.id,f.owner_id,NULL,NULL,f.side,f.quantity,f.price,
                        f.fee,f.fee_currency,NULL,f.environment,f.executed_at,
                        f.external_trade_id,f.symbol,'CRYPTO',f.account_id,NULL,
                        '人工订单',NULL,f.order_id
                 FROM platform_manual_fills f
                 """
        with self._connect() as connection:
            multi_available = (
                connection.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='lab_multi_runs'"
                ).fetchone()
                is not None
            )
        if multi_available:
            sql += """
                 UNION ALL
                 SELECT 'multi_'||r.id||'_'||f.event_time||'_'||f.sequence,r.owner,r.id,NULL,
                        json_extract(f.payload,'$.side'),
                        CAST(json_extract(f.payload,'$.quantity') AS TEXT),
                        CAST(json_extract(f.payload,'$.price') AS TEXT),
                        CAST(json_extract(f.payload,'$.fee') AS TEXT),
                        'CNY',CAST(json_extract(f.payload,'$.realized_pnl') AS TEXT),'platform_sim',
                        strftime('%Y-%m-%dT%H:%M:%S',json_extract(f.payload,'$.time'),'unixepoch')||'+00:00',
                        NULL,json_extract(f.payload,'$.symbol'),'CN',r.id,r.release_id,s.name,s.version,
                        'multi_order_'||r.id||'_'||f.event_time||'_'||f.sequence
                 FROM lab_multi_trades f JOIN lab_multi_runs r ON r.id=f.run_id
                 JOIN strategy_releases s ON s.id=r.release_id
            """
        sql += ") AS records WHERE owner_id=?"
        args: list[Any] = [owner]
        for clause, value in (
            ("market", market),
            ("environment", environment),
            ("run_id", run_id),
            ("account_id", account_id),
            ("release_id", release_id),
        ):
            if value:
                sql += f" AND {clause}=?"
                args.append(value)
        if date_from:
            sql += " AND executed_at>=?"
            args.append(date_from)
        if date_to:
            sql += " AND executed_at<=?"
            args.append(date_to + "T23:59:59.999999+00:00" if len(date_to) == 10 else date_to)
        sql += " ORDER BY executed_at DESC LIMIT ? OFFSET ?"
        args.extend([limit, offset])
        with self._connect() as connection:
            fills = [dict(row) for row in connection.execute(sql, args)]
            accounts = self.list_accounts(owner)
            runs = self.list_runs(owner, market, environment)
            multi_positions = []
            if multi_available and market in (None, "CN") and environment in (None, "platform_sim"):
                multi_accounts, multi_runs, multi_positions = self._portfolio_ledger(
                    connection, owner
                )
                accounts.extend(multi_accounts)
                runs.extend(multi_runs)
        for fill in fills:
            fill["pnl_currency"] = (
                fill["symbol"].rsplit("-", 1)[-1]
                if fill["market"] == "CRYPTO" and "-" in fill["symbol"]
                else ("CNY" if fill["market"] == "CN" else "USD")
            )
        if run_id:
            runs = [run for run in runs if run["id"] == run_id]
        if account_id:
            runs = [run for run in runs if run["account_id"] == account_id]
        if release_id:
            runs = [run for run in runs if run["release_id"] == release_id]
        totals: dict[str, dict[str, Any]] = {}
        for run in runs:
            currency = run["currency"]
            total_key = f"{run['environment']}:{currency}"
            bucket = totals.setdefault(
                total_key,
                {
                    "environment": run["environment"],
                    "currency": currency,
                    "equity": Decimal("0"),
                    "cash": Decimal("0"),
                    "profit": Decimal("0"),
                    "valuation_complete": True,
                },
            )
            if bucket["valuation_complete"] is False or run["valuation_complete"] is False:
                bucket["valuation_complete"] = False
            elif bucket["valuation_complete"] is None or run["valuation_complete"] is None:
                bucket["valuation_complete"] = None
            bucket["equity"] += _decimal(run["equity"])
            bucket["cash"] += _decimal(run["cash"])
            bucket["profit"] += _decimal(run["equity"]) - _decimal(run["initial_cash"])
        return {
            "accounts": accounts,
            "manual_accounts": self.manual_accounts(owner),
            "account_assets": [
                self.account_assets(owner, item["id"])
                for item in accounts
                if item["environment"] != "platform_sim"
                and (not environment or item["environment"] == environment)
                and (not account_id or item["id"] == account_id)
            ],
            "runs": runs,
            "totals": {
                key: {
                    name: _text(value) if isinstance(value, Decimal) else value
                    for name, value in values.items()
                }
                for key, values in totals.items()
            },
            "fills": fills,
            "positions": [
                {
                    "run_id": run["id"],
                    "account_id": run["account_id"],
                    "strategy_name": run["strategy_name"],
                    "strategy_version": run["strategy_version"],
                    "market": run["market"],
                    "environment": run["environment"],
                    "symbol": run["symbol"],
                    "quantity": run["quantity"],
                    "average_cost": run["average_cost"],
                    "mark_price": run["mark_price"],
                    "market_value": run["position_value"],
                    "unrealized_pnl": _text(
                        (_decimal(run["mark_price"]) - _decimal(run["average_cost"]))
                        * _decimal(run["quantity"])
                    )
                    if run["mark_price"] is not None
                    else None,
                }
                for run in runs
                if run.get("execution_mode") != "portfolio_sim" and _decimal(run["quantity"]) > 0
            ]
            + [p for p in multi_positions if any(run["id"] == p["run_id"] for run in runs)],
            "limit": limit,
            "offset": offset,
        }

    def _portfolio_ledger(self, connection, owner):
        accounts, runs, positions = [], [], []
        rows = connection.execute(
            """SELECT r.*,s.name,s.version FROM lab_multi_runs r
               JOIN strategy_releases s ON s.id=r.release_id WHERE r.owner=?""",
            (owner,),
        )
        for row in rows:
            settings = json.loads(row["settings"])
            latest = json.loads(row["latest"]) if row["latest"] else {}
            initial = settings["initial_capital"]
            account = {
                "id": row["id"],
                "name": row["name"],
                "market": "CN",
                "environment": "platform_sim",
                "currency": "CNY",
                "venue": "platform",
                "status": "connected",
                "created_at": row["updated_at"],
            }
            accounts.append(account)
            common = {
                "id": row["id"],
                "account_id": row["id"],
                "release_id": row["release_id"],
                "strategy_name": row["name"],
                "strategy_version": row["version"],
                "market": "CN",
                "environment": "platform_sim",
                "currency": "CNY",
            }
            runs.append(
                {
                    **common,
                    "status": row["status"],
                    "execution_mode": "portfolio_sim",
                    "symbol": "多股组合",
                    "symbols": settings["symbols"],
                    "interval": settings["interval"],
                    "initial_cash": str(initial),
                    "cash": str(latest.get("cash", initial)),
                    "equity": str(latest.get("equity", initial)),
                    "latest_error": row["error"],
                    "return_rate": _text(
                        _decimal(latest.get("equity", initial)) / _decimal(initial) - 1
                    ),
                    "valuation_complete": row["status"] == "active" and bool(latest),
                    "updated_at": row["updated_at"],
                    "last_bar_time": latest.get("time"),
                }
            )
            for position in latest.get("positions", []):
                positions.append(
                    {
                        **common,
                        "run_id": row["id"],
                        "symbol": position["symbol"],
                        **{
                            key: str(position[key]) if position.get(key) is not None else None
                            for key in (
                                "quantity",
                                "average_cost",
                                "mark_price",
                                "market_value",
                                "unrealized_pnl",
                            )
                        },
                    }
                )
        return accounts, runs, positions
