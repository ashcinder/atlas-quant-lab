from __future__ import annotations

import json
import sqlite3
from uuid import uuid4

from fastapi import HTTPException

from .common import _iso, _now, _text
from .models import (
    RunCreate,
)


class RunLifecycle:
    def create_run(self, owner: str, request: RunCreate):
        self._ensure_accounts(owner)
        with self._connect() as connection:
            release = self._release_for(connection, request.release_id)
            if release["source_kind"] == "multi_python":
                raise HTTPException(422, "多股版本请使用 A 股多股模拟入口")
            execution_mode = json.loads(release["snapshot"]).get("execution_mode", "candles")
            if request.behavior_position_limit_bps is not None and (
                request.environment != "platform_sim" or execution_mode != "candles"
            ):
                raise HTTPException(422, "仓位约束监测仅支持平台模拟的K线运行")
            if execution_mode in {
                "quote_probe",
                "private_runner",
            } and (
                request.environment != "platform_sim"
                or request.market != "CRYPTO"
                or request.symbol.upper() != "BTC-USDT"
            ):
                raise HTTPException(422, "报价联调与私有执行当前仅支持 BTC-USDT 平台模拟账户")
            if request.market not in json.loads(release["markets"]):
                raise HTTPException(422, "此策略版本不支持所选市场")
            if release["owner_id"] != owner:
                sub = connection.execute(
                    "SELECT * FROM strategy_subscriptions WHERE id=? AND owner_id=? "
                    "AND release_id=? AND status='active'",
                    (request.subscription_id, owner, request.release_id),
                ).fetchone()
                if sub is None:
                    raise HTTPException(403, "需要有效订阅才能运行此策略版本")
            currency = (
                request.symbol.upper().rsplit("-", 1)[-1]
                if request.market == "CRYPTO"
                else ("CNY" if request.market == "CN" else "USD")
            )
            if request.market == "CRYPTO" and currency not in {"USD", "USDT"}:
                raise HTTPException(422, "加密货币第一版仅支持 USD 或 USDT 计价现货")
            account_id = request.account_id
            if account_id is None and request.environment == "platform_sim":
                account_id = connection.execute(
                    "SELECT id FROM strategy_accounts WHERE owner_id=? AND market=? "
                    "AND environment='platform_sim' AND currency=?",
                    (owner, request.market, currency),
                ).fetchone()[0]
            account = connection.execute(
                "SELECT * FROM strategy_accounts WHERE id=? AND owner_id=?", (account_id, owner)
            ).fetchone()
            if (
                account is None
                or account["market"] != request.market
                or account["environment"] != request.environment
                or account["currency"] != currency
            ):
                raise HTTPException(422, "账户与市场或环境不匹配")
            if request.environment != "platform_sim":
                conflict = connection.execute(
                    "SELECT 1 FROM strategy_runs WHERE owner_id=? AND account_id=? "
                    "AND symbol=? AND status IN ('active','paused')",
                    (owner, account_id, request.symbol.upper()),
                ).fetchone()
                if conflict:
                    raise HTTPException(409, "同一真实账户和标的已有活动策略")
            identifier = f"run_{uuid4().hex[:18]}"
            now = _iso()
            cash = _text(request.initial_cash)
            connection.execute(
                """INSERT INTO strategy_runs (
                   id,owner_id,release_id,subscription_id,account_id,market,environment,
                   symbol,interval,initial_cash,cash,quantity,average_cost,realized_pnl,
                   commission_rate,slippage_rate,max_position,max_participation,stop_loss,
                   take_profit,status,last_bar_time,pending_target,
                   latest_signal,latest_error,lease_until,created_at,updated_at,
                   behavior_position_limit_bps
                   ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',NULL,'0',
                             NULL,NULL,0,?,?,?)""",
                (
                    identifier,
                    owner,
                    request.release_id,
                    request.subscription_id,
                    account_id,
                    request.market,
                    request.environment,
                    request.symbol.upper(),
                    request.interval,
                    cash,
                    cash,
                    "0.00000000",
                    "0.00000000",
                    "0.00000000",
                    _text(request.commission_rate),
                    _text(request.slippage_rate),
                    _text(request.max_position),
                    _text(request.max_participation),
                    _text(request.stop_loss),
                    _text(request.take_profit),
                    now,
                    now,
                    request.behavior_position_limit_bps,
                ),
            )
            connection.execute(
                "INSERT INTO strategy_fund_events VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    f"capital_{identifier}",
                    owner,
                    identifier,
                    account_id,
                    request.environment,
                    "initial_allocation",
                    cash,
                    currency,
                    now,
                ),
            )
            connection.execute(
                "UPDATE strategy_runs SET demo_auto=? WHERE id=?",
                ("1" if request.demo_auto else "0", identifier),
            )
        return self.get_run(owner, identifier)

    def set_status(self, owner: str, identifier: str, action: str):
        allowed = {
            "start": ("active", ("draft", "paused", "error")),
            "resume": ("active", ("paused", "error")),
            "pause": ("paused", ("active",)),
            "stop": ("stopped", ("draft", "active", "paused", "error")),
        }
        if action not in allowed:
            raise HTTPException(404, "未知运行操作")
        target, sources = allowed[action]
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT status,account_id,symbol,environment,subscription_id FROM strategy_runs "
                "WHERE id=? AND owner_id=?",
                (identifier, owner),
            ).fetchone()
            if row is None:
                raise HTTPException(404, "运行实例不存在")
            if row["status"] not in sources:
                raise HTTPException(409, "当前状态不能执行此操作")
            if target == "active" and row["subscription_id"]:
                subscription = connection.execute(
                    "SELECT status FROM strategy_subscriptions WHERE id=? AND owner_id=?",
                    (row["subscription_id"], owner),
                ).fetchone()
                if subscription is None or subscription["status"] != "active":
                    raise HTTPException(409, "订阅已失效，无法恢复运行")
            if target == "active" and row["environment"] != "platform_sim":
                conflict = connection.execute(
                    "SELECT 1 FROM strategy_runs WHERE owner_id=? AND account_id=? "
                    "AND symbol=? AND id<>? AND status IN ('active','paused')",
                    (owner, row["account_id"], row["symbol"], identifier),
                ).fetchone()
                if conflict:
                    raise HTTPException(409, "同一真实账户和标的已有活动策略")
            try:
                connection.execute(
                    "UPDATE strategy_runs SET status=?,latest_error=NULL,updated_at=?,"
                    "needs_reanchor=? WHERE id=?",
                    (target, _iso(), "1" if target == "active" else "0", identifier),
                )
                if target == "active":
                    connection.execute(
                        "UPDATE strategy_runs SET execution_not_before=? WHERE id=?",
                        (str(_now().timestamp()), identifier),
                    )
            except sqlite3.IntegrityError as exc:
                raise HTTPException(409, "同一真实账户和标的已有活动策略") from exc
        return self.get_run(owner, identifier)
