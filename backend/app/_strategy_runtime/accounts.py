from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import datetime
from decimal import Decimal

from fastapi import HTTPException

from .common import _decimal, _iso, _now, _text


class Accounts:
    def _ensure_accounts(self, owner: str):
        defaults = [("CRYPTO", "USDT"), ("CRYPTO", "USD"), ("US", "USD"), ("CN", "CNY")]
        with self._connect() as connection:
            for market, currency in defaults:
                account_seed = owner + market
                if market == "CRYPTO" and currency == "USD":
                    account_seed += currency
                connection.execute(
                    "INSERT OR IGNORE INTO strategy_accounts VALUES (?,?,?,?,?,?,?)",
                    (
                        f"sim_{hashlib.sha256(account_seed.encode()).hexdigest()[:18]}",
                        owner,
                        f"{market} USD 模拟账户"
                        if market == "CRYPTO" and currency == "USD"
                        else f"{market} 模拟账户",
                        market,
                        "platform_sim",
                        currency,
                        _iso(),
                    ),
                )
            from app.trading import Exchange

            for venue in ("BINANCE", "OKX"):
                exchange = Exchange(venue.lower(), owner=owner)
                if not exchange.configured:
                    continue
                mode = exchange.mode
                environment = "live" if mode == "live" else "exchange_test"
                fingerprint = exchange.fingerprint()
                account_id = hashlib.sha256(
                    f"{owner}:{venue}:{mode}:{fingerprint}".encode()
                ).hexdigest()[:18]
                connection.execute(
                    "INSERT OR IGNORE INTO strategy_accounts VALUES (?,?,?,?,?,?,?)",
                    (
                        f"exchange_{account_id}",
                        owner,
                        f"{venue.title()} {'实盘' if mode == 'live' else '测试'}账户 "
                        f"· {account_id[:6]}",
                        "CRYPTO",
                        environment,
                        "USDT",
                        _iso(),
                    ),
                )
                connection.execute(
                    "INSERT OR IGNORE INTO strategy_account_bindings VALUES (?,?)",
                    (f"exchange_{account_id}", fingerprint),
                )

    def manual_accounts(self, owner: str):
        with self._connect() as connection:
            exists = connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='ledgers'"
            ).fetchone()
            if not exists:
                return []
            row = connection.execute(
                "SELECT data FROM ledgers WHERE owner_id=?", (owner,)
            ).fetchone()
        if row is None:
            return []
        return [
            {"id": item["id"], "name": item["name"], "currency": item["currency"]}
            for item in json.loads(row["data"]).get("accounts", [])
        ]

    def link_account(self, owner: str, identifier: str, manual_account_id: str | None):
        if manual_account_id and not any(
            item["id"] == manual_account_id for item in self.manual_accounts(owner)
        ):
            raise HTTPException(404, "手工账户不存在或不属于当前用户")
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            account = connection.execute(
                "SELECT environment FROM strategy_accounts WHERE id=? AND owner_id=?",
                (identifier, owner),
            ).fetchone()
            if account is None or account["environment"] != "live":
                raise HTTPException(422, "仅实盘账户可关联手工账本，模拟资产不能关联真实资产")
            if manual_account_id is None:
                connection.execute(
                    "DELETE FROM strategy_account_links WHERE account_id=?", (identifier,)
                )
            else:
                try:
                    connection.execute(
                        "INSERT INTO strategy_account_links VALUES (?,?,?) "
                        "ON CONFLICT(account_id) DO UPDATE "
                        "SET manual_account_id=excluded.manual_account_id",
                        (identifier, owner, manual_account_id),
                    )
                except sqlite3.IntegrityError as exc:
                    raise HTTPException(409, "该手工账户已关联其他交易账户") from exc
        return {"account_id": identifier, "manual_account_id": manual_account_id}

    def sync_account(self, owner: str, identifier: str):
        from app.trading import Exchange

        with self._connect() as connection:
            account = connection.execute(
                "SELECT a.*,b.fingerprint FROM strategy_accounts a "
                "LEFT JOIN strategy_account_bindings b ON b.account_id=a.id "
                "WHERE a.id=? AND a.owner_id=?",
                (identifier, owner),
            ).fetchone()
        if account is None:
            raise HTTPException(404, "账户不存在")
        if account["environment"] == "platform_sim":
            raise HTTPException(422, "平台模拟账户无需交易所同步")
        venue = "okx" if account["name"].lower().startswith("okx") else "binance"
        exchange = Exchange(venue, owner=owner)
        if account["fingerprint"] != exchange.fingerprint():
            raise HTTPException(409, "账户凭据已变化，请切回原账户")
        balances = exchange.account()
        prices = {"USDT": Decimal("1")}
        if any(
            item["asset"] != "USDT"
            and _decimal(item["available"]) + _decimal(item["locked"] or "0") != 0
            for item in balances
        ):
            try:
                prices.update(exchange.spot_prices())
            except HTTPException:
                pass  # Preserve quantities; incomplete valuations never become zero.
        # Save raw units and a timestamped valuation, never infer deposits or PnL.
        clean = []
        for item in balances:
            available = _decimal(item["available"])
            locked = _decimal(item["locked"] or "0")
            clean.append(
                {
                    "asset": item["asset"],
                    "available": format(available, "f"),
                    "locked": format(locked, "f"),
                    "total": format(available + locked, "f"),
                    "value_usdt": format((available + locked) * prices[item["asset"]], "f")
                    if item["asset"] in prices
                    else "0"
                    if available + locked == 0
                    else None,
                }
            )
        with self._connect() as connection:
            connection.execute(
                "INSERT OR REPLACE INTO strategy_account_snapshots VALUES (?,?,?,?,?,?)",
                (identifier, owner, json.dumps(clean), "synced", None, _iso()),
            )
            # Mark all attributed strategy holdings using the same venue snapshot
            # as the account total, rather than treating fill prices as current prices.
            for run in connection.execute(
                "SELECT id,symbol,cash,quantity,initial_cash FROM strategy_runs "
                "WHERE owner_id=? AND account_id=?",
                (owner, identifier),
            ).fetchall():
                mark = prices.get(run["symbol"].split("-")[0])
                if mark is None:
                    continue
                cash = _decimal(run["cash"])
                position = _decimal(run["quantity"]) * mark
                initial = _decimal(run["initial_cash"])
                connection.execute(
                    "INSERT OR REPLACE INTO strategy_equity VALUES (?,?,?,?,?,?,?,?,?)",
                    (
                        run["id"],
                        owner,
                        int(_now().timestamp()),
                        _text(cash + position),
                        _text(cash),
                        _text(position),
                        _text(mark),
                        _text((cash + position - initial) / initial),
                        _iso(),
                    ),
                )
        return self.account_assets(owner, identifier)

    def account_assets(self, owner: str, identifier: str):
        with self._connect() as connection:
            account = connection.execute(
                "SELECT * FROM strategy_accounts WHERE id=? AND owner_id=?", (identifier, owner)
            ).fetchone()
            if account is None:
                raise HTTPException(404, "账户不存在")
            snapshot = connection.execute(
                "SELECT * FROM strategy_account_snapshots WHERE account_id=? AND owner_id=?",
                (identifier, owner),
            ).fetchone()
            linked = connection.execute(
                "SELECT manual_account_id FROM strategy_account_links "
                "WHERE account_id=? AND owner_id=?",
                (identifier, owner),
            ).fetchone()
            runs = connection.execute(
                "SELECT symbol,quantity FROM strategy_runs WHERE account_id=? AND owner_id=?",
                (identifier, owner),
            ).fetchall()
        attributed: dict[str, Decimal] = {}
        for run in runs:
            asset = run["symbol"].split("-")[0]
            attributed[asset] = attributed.get(asset, Decimal("0")) + _decimal(run["quantity"])
        rows = json.loads(snapshot["balances"]) if snapshot else []
        for asset in attributed:
            if not any(item["asset"] == asset for item in rows) and snapshot:
                rows.append({"asset": asset, "available": "0", "locked": "0", "total": "0"})
        mismatch = False
        for item in rows:
            quantity = attributed.get(item["asset"], Decimal("0"))
            difference = _decimal(item["total"]) - quantity
            item["attributed_quantity"] = format(quantity, "f")
            item["unattributed_quantity"] = format(max(difference, Decimal("0")), "f")
            item["reconciliation_shortfall"] = format(min(difference, Decimal("0")), "f")
            mismatch |= difference < 0
        complete = bool(snapshot) and all(item.get("value_usdt") is not None for item in rows)
        known_value = sum(
            (_decimal(item["value_usdt"]) for item in rows if item.get("value_usdt") is not None),
            Decimal("0"),
        )
        stale = (
            not snapshot
            or (_now() - datetime.fromisoformat(snapshot["synced_at"])).total_seconds() > 300
        )
        return {
            "account_id": identifier,
            "valuation_complete": complete and not stale,
            "valuation_stale": stale,
            "known_value_usdt": format(known_value, "f") if snapshot else None,
            "total_value_usdt": format(known_value, "f") if complete and not stale else None,
            "manual_account_id": linked["manual_account_id"] if linked else None,
            "name": account["name"],
            "environment": account["environment"],
            "balances": rows,
            "status": "reconciliation_required"
            if mismatch
            else "synced"
            if snapshot
            else "not_synced",
            "synced_at": snapshot["synced_at"] if snapshot else None,
            "message": "余额不足以覆盖策略归属持仓，差异待核实"
            if mismatch
            else "非平台资产保留为未归属；账户收益因历史成本不完整暂不可计算",
        }

    def list_accounts(self, owner: str):
        self._ensure_accounts(owner)
        with self._connect() as connection:
            return [
                dict(row)
                for row in connection.execute(
                    "SELECT id,name,market,environment,currency,created_at "
                    "FROM strategy_accounts WHERE owner_id=? ORDER BY market",
                    (owner,),
                )
            ]
