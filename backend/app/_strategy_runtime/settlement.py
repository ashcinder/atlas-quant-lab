from __future__ import annotations

import json
from datetime import UTC, datetime
from decimal import ROUND_DOWN, Decimal
from uuid import uuid4

from app.compute_mode import browser_compute_enabled

from .common import _decimal, _iso, _now, _text


class BarSettlement:
    def _process_bar(
        self,
        owner,
        identifier,
        release,
        frame,
        targets,
        reasons,
        times,
        index,
        *,
        quoted=False,
        decision_target=None,
        execution_epoch=None,
    ):
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            run = connection.execute(
                "SELECT * FROM strategy_runs WHERE id=? AND owner_id=?", (identifier, owner)
            ).fetchone()
            if browser_compute_enabled():
                if float(run["demand_until"]) <= _now().timestamp():
                    return False
                if (
                    release["owner_id"] != owner
                    and not connection.execute(
                        "SELECT 1 FROM strategy_subscriptions WHERE owner_id=? "
                        "AND release_id=? AND status='active'",
                        (owner, release["id"]),
                    ).fetchone()
                ):
                    return False
            if (
                run["status"] != "active"
                or times[index] <= (run["last_bar_time"] or 0)
                or (execution_epoch is not None and run["execution_not_before"] != execution_epoch)
            ):
                return False
            cash = _decimal(run["cash"])
            quantity = _decimal(run["quantity"])
            average = _decimal(run["average_cost"])
            realized = _decimal(run["realized_pnl"])
            initial = _decimal(run["initial_cash"])
            open_price = _decimal(frame.iloc[index]["open"])
            mark = _decimal(frame.iloc[index]["close"])
            target = min(
                max(
                    _decimal(run["pending_target"] if decision_target is None else decision_target),
                    Decimal("0"),
                ),
                _decimal(run["max_position"]),
            )
            commission = _decimal(run["commission_rate"])
            slippage = _decimal(run["slippage_rate"])
            risk_reason = None
            force_exit = run["exit_pending"] == "1"
            if force_exit:
                target = Decimal("0")
                risk_reason = "风控退出继续执行"
            if quantity > 0 and average > 0:
                stop_loss = _decimal(run["stop_loss"])
                take_profit = _decimal(run["take_profit"])
                if stop_loss and open_price <= average * (Decimal("1") - stop_loss):
                    target = Decimal("0")
                    risk_reason = "止损触发"
                    force_exit = True
                elif take_profit and open_price >= average * (Decimal("1") + take_profit):
                    target = Decimal("0")
                    risk_reason = "止盈触发"
                    force_exit = True
            equity_open = cash + quantity * open_price
            desired = target * equity_open / open_price if open_price else quantity
            if (
                release["source_kind"] == "builtin"
                and release["strategy_id"] == "scheduled_dca"
                and not force_exit
            ):
                # A due contribution spends a fixed gross amount; price changes and
                # non-due bars must not rebalance or sell the accumulated holding.
                amount = _decimal(json.loads(release["snapshot"])["params"]["amount"])
                headroom = max(
                    Decimal("0"),
                    _decimal(run["max_position"]) * equity_open - quantity * open_price,
                )
                budget = min(amount, cash, headroom) if target > 0 else Decimal("0")
                desired = quantity + budget / (
                    open_price * (Decimal("1") + slippage) * (Decimal("1") + commission)
                )
            if run["market"] == "CN":
                desired = (desired / 100).to_integral_value(rounding=ROUND_DOWN) * 100
            delta = desired - quantity
            if run["environment"] == "platform_sim" and times[index] < float(
                run["execution_not_before"]
            ):
                # A bar already open when the user starts/resumes cannot be
                # filled retrospectively at that bar's opening price.
                delta = Decimal("0")
            if decision_target is not None:
                connection.execute(
                    "INSERT INTO strategy_signals "
                    "(id,owner_id,run_id,bar_time,target,reason,status,created_at) "
                    "VALUES (?,?,?,?,?,?,?,?)",
                    (
                        f"sig_{uuid4().hex[:18]}",
                        owner,
                        identifier,
                        times[index],
                        str(decision_target),
                        str(reasons.iloc[index]),
                        "received",
                        _iso(),
                    ),
                )
            previous = connection.execute(
                "SELECT id FROM strategy_signals WHERE run_id=? AND bar_time=?",
                (identifier, times[index] if decision_target is not None else run["last_bar_time"]),
            ).fetchone()
            signal_id = previous["id"] if previous else f"sig_{uuid4().hex[:18]}"
            if run["environment"] != "platform_sim":
                connection.execute(
                    "UPDATE strategy_signals SET status='superseded' WHERE run_id=? "
                    "AND id<>? AND status IN ('recommendation','partially_filled')",
                    (identifier, signal_id),
                )
            if risk_reason and previous:
                connection.execute(
                    "UPDATE strategy_signals SET reason=? WHERE id=?", (risk_reason, signal_id)
                )
            if run["environment"] == "platform_sim" and abs(delta) > Decimal("0.00000001"):
                side = "buy" if delta > 0 else "sell"
                qty = abs(delta)
                volume_limit = _decimal(frame.iloc[index]["volume"]) * _decimal(
                    run["max_participation"]
                )
                if quoted:
                    # Probe fills use fresh top-of-book liquidity, not candle volume.
                    volume_limit = min(
                        _decimal(frame.iloc[index]["volume"]), Decimal("100") / open_price
                    )
                if run["market"] == "CN":
                    volume_limit = (volume_limit / 100).to_integral_value(rounding=ROUND_DOWN) * 100
                qty = min(qty, volume_limit)
                price = open_price * (
                    Decimal("1") + slippage if side == "buy" else Decimal("1") - slippage
                )
                if side == "buy":
                    qty = min(qty, cash / (price * (Decimal("1") + commission)))
                    if run["market"] == "CN":
                        qty = (qty / 100).to_integral_value(rounding=ROUND_DOWN) * 100
                    qty = qty.quantize(Decimal("0.00000001"), rounding=ROUND_DOWN)
                    cost = qty * price
                    fee = cost * commission
                    new_qty = quantity + qty
                    average = (
                        (quantity * average + cost + fee) / new_qty if new_qty else Decimal("0")
                    )
                    cash -= cost + fee
                    quantity = new_qty
                    pnl = Decimal("0")
                else:
                    qty = min(qty, quantity)
                    proceeds = qty * price
                    fee = proceeds * commission
                    pnl = (price - average) * qty - fee
                    cash += proceeds - fee
                    quantity -= qty
                    realized += pnl
                    if quantity <= Decimal("0.00000001"):
                        quantity = Decimal("0")
                        average = Decimal("0")
                connection.execute(
                    "INSERT OR IGNORE INTO strategy_orders VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (
                        f"sim_order_{signal_id}",
                        owner,
                        identifier,
                        signal_id,
                        run["environment"],
                        side,
                        _text(abs(delta)),
                        _text(qty),
                        "filled"
                        if qty >= abs(delta)
                        else "partial_expired"
                        if qty > 0
                        else "expired",
                        datetime.fromtimestamp(times[index], UTC).isoformat(),
                    ),
                )
                if qty > Decimal("0.00000001"):
                    connection.execute(
                        "INSERT OR IGNORE INTO strategy_fills VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (
                            f"fill_{uuid4().hex[:18]}",
                            owner,
                            identifier,
                            signal_id,
                            side,
                            _text(qty),
                            _text(price),
                            _text(fee),
                            run["symbol"].rsplit("-", 1)[-1]
                            if run["market"] == "CRYPTO"
                            else ("CNY" if run["market"] == "CN" else "USD"),
                            _text(pnl),
                            run["environment"],
                            datetime.fromtimestamp(times[index], UTC).isoformat(),
                            None,
                        ),
                    )
                    connection.execute(
                        "UPDATE strategy_signals SET status='filled',side=?,quantity=?,"
                        "reference_price=? WHERE id=?",
                        (side, _text(qty), _text(price), signal_id),
                    )
            elif run["environment"] != "platform_sim" and abs(delta) > Decimal("0.00000001"):
                side = "buy" if delta > 0 else "sell"
                qty = abs(delta)
                connection.execute(
                    "UPDATE strategy_signals SET status='recommendation',side=?,quantity=?,"
                    "reference_price=? WHERE id=?",
                    (side, _text(qty), _text(open_price), signal_id),
                )
            next_target = min(
                max(_decimal(targets.iloc[index]), Decimal("0")),
                _decimal(run["max_position"]),
            )
            if force_exit and quantity > Decimal("0.00000001"):
                next_target = Decimal("0")
            elif quantity <= Decimal("0.00000001"):
                force_exit = False
            reason = str(reasons.iloc[index])
            next_signal = f"sig_{uuid4().hex[:18]}"
            connection.execute(
                "INSERT OR IGNORE INTO strategy_signals "
                "(id,owner_id,run_id,bar_time,target,reason,status,created_at) "
                "VALUES (?,?,?,?,?,?,?,?)",
                (
                    next_signal,
                    owner,
                    identifier,
                    times[index],
                    _text(next_target),
                    reason,
                    "queued",
                    _iso(),
                ),
            )
            position = quantity * mark
            equity = cash + position
            return_rate = (equity - initial) / initial
            connection.execute(
                "INSERT OR IGNORE INTO strategy_equity VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    identifier,
                    owner,
                    times[index],
                    _text(equity),
                    _text(cash),
                    _text(position),
                    _text(mark),
                    _text(return_rate),
                    _iso(),
                ),
            )
            connection.execute(
                "UPDATE strategy_runs SET cash=?,quantity=?,average_cost=?,realized_pnl=?,"
                "last_bar_time=?,pending_target=?,latest_signal=?,latest_error=NULL,"
                "exit_pending=?,updated_at=? WHERE id=?",
                (
                    _text(cash),
                    _text(quantity),
                    _text(average),
                    _text(realized),
                    times[index],
                    _text(next_target),
                    reason,
                    "1" if force_exit else "0",
                    _iso(),
                    identifier,
                ),
            )
            return True
