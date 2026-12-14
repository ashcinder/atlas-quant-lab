from __future__ import annotations

from pathlib import Path

from app.config import DB_PATH
from app.database import transaction
from app.trade_facts import ensure_manual_fills


class RuntimeDatabase:
    def __init__(self, data_service, path: Path = DB_PATH):
        self.data_service = data_service
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self):
        return transaction(self.path, timeout=20, foreign_keys=True)

    def _initialize(self):
        with self._connect() as connection:
            connection.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS strategy_releases (
                    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, strategy_key TEXT NOT NULL,
                    name TEXT NOT NULL, version INTEGER NOT NULL, source_kind TEXT NOT NULL,
                    strategy_id TEXT NOT NULL, snapshot TEXT NOT NULL, markets TEXT NOT NULL,
                    description TEXT NOT NULL, content_hash TEXT NOT NULL, created_at TEXT NOT NULL,
                    UNIQUE(owner_id, strategy_key, version)
                );
                CREATE TABLE IF NOT EXISTS strategy_subscriptions (
                    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, release_id TEXT NOT NULL,
                    status TEXT NOT NULL, created_at TEXT NOT NULL, cancelled_at TEXT,
                    UNIQUE(owner_id, release_id),
                    FOREIGN KEY(release_id) REFERENCES strategy_releases(id)
                );
                CREATE TABLE IF NOT EXISTS strategy_accounts (
                    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL,
                    market TEXT NOT NULL, environment TEXT NOT NULL, currency TEXT NOT NULL,
                    created_at TEXT NOT NULL, UNIQUE(owner_id, market, environment, name)
                );
                CREATE TABLE IF NOT EXISTS strategy_account_links (
                    account_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL,
                    manual_account_id TEXT NOT NULL, UNIQUE(owner_id,manual_account_id)
                );
                CREATE TABLE IF NOT EXISTS strategy_account_snapshots (
                    account_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL,
                    balances TEXT NOT NULL, status TEXT NOT NULL, message TEXT,
                    synced_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS strategy_account_bindings (
                    account_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS strategy_runs (
                    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, release_id TEXT NOT NULL,
                    subscription_id TEXT, account_id TEXT NOT NULL, market TEXT NOT NULL,
                    environment TEXT NOT NULL, symbol TEXT NOT NULL, interval TEXT NOT NULL,
                    initial_cash TEXT NOT NULL, cash TEXT NOT NULL, quantity TEXT NOT NULL,
                    average_cost TEXT NOT NULL, realized_pnl TEXT NOT NULL,
                    commission_rate TEXT NOT NULL, slippage_rate TEXT NOT NULL,
                    max_position TEXT NOT NULL DEFAULT '0.95',
                    max_participation TEXT NOT NULL DEFAULT '0.01',
                    stop_loss TEXT NOT NULL DEFAULT '0', take_profit TEXT NOT NULL DEFAULT '0',
                    exit_pending TEXT NOT NULL DEFAULT '0',
                    status TEXT NOT NULL, last_bar_time INTEGER, pending_target TEXT NOT NULL,
                    latest_signal TEXT, latest_error TEXT, lease_until REAL NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    FOREIGN KEY(release_id) REFERENCES strategy_releases(id),
                    FOREIGN KEY(subscription_id) REFERENCES strategy_subscriptions(id),
                    FOREIGN KEY(account_id) REFERENCES strategy_accounts(id)
                );
                CREATE TABLE IF NOT EXISTS strategy_signals (
                    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, run_id TEXT NOT NULL,
                    bar_time INTEGER NOT NULL, target TEXT NOT NULL, reason TEXT NOT NULL,
                    status TEXT NOT NULL, created_at TEXT NOT NULL, side TEXT,
                    quantity TEXT, reference_price TEXT,
                    UNIQUE(run_id, bar_time), FOREIGN KEY(run_id) REFERENCES strategy_runs(id)
                );
                CREATE TABLE IF NOT EXISTS strategy_fills (
                    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, run_id TEXT NOT NULL,
                    signal_id TEXT NOT NULL, side TEXT NOT NULL, quantity TEXT NOT NULL,
                    price TEXT NOT NULL, fee TEXT NOT NULL, fee_currency TEXT NOT NULL,
                    realized_pnl TEXT NOT NULL, environment TEXT NOT NULL,
                    executed_at TEXT NOT NULL, external_trade_id TEXT,
                    UNIQUE(run_id, signal_id), FOREIGN KEY(run_id) REFERENCES strategy_runs(id)
                );
                CREATE TABLE IF NOT EXISTS strategy_external_fills (
                    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, run_id TEXT NOT NULL,
                    signal_id TEXT NOT NULL, order_id TEXT NOT NULL, account_id TEXT NOT NULL,
                    symbol TEXT NOT NULL, side TEXT NOT NULL, quantity TEXT NOT NULL,
                    price TEXT NOT NULL, fee TEXT NOT NULL, fee_currency TEXT NOT NULL,
                    realized_pnl TEXT NOT NULL, environment TEXT NOT NULL,
                    executed_at TEXT NOT NULL, external_trade_id TEXT NOT NULL,
                    UNIQUE(owner_id,account_id,environment,symbol,external_trade_id),
                    FOREIGN KEY(run_id) REFERENCES strategy_runs(id)
                );
                CREATE TABLE IF NOT EXISTS strategy_orders (
                    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, run_id TEXT NOT NULL,
                    signal_id TEXT NOT NULL UNIQUE, environment TEXT NOT NULL,
                    side TEXT NOT NULL, requested_quantity TEXT NOT NULL,
                    filled_quantity TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL,
                    FOREIGN KEY(run_id) REFERENCES strategy_runs(id)
                );
                CREATE TABLE IF NOT EXISTS strategy_fund_events (
                    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, run_id TEXT NOT NULL,
                    account_id TEXT NOT NULL, environment TEXT NOT NULL,
                    event_type TEXT NOT NULL, amount TEXT NOT NULL, currency TEXT NOT NULL,
                    created_at TEXT NOT NULL, UNIQUE(run_id,event_type)
                );
                CREATE TABLE IF NOT EXISTS strategy_equity (
                    run_id TEXT NOT NULL, owner_id TEXT NOT NULL, bar_time INTEGER NOT NULL,
                    equity TEXT NOT NULL, cash TEXT NOT NULL, position_value TEXT NOT NULL,
                    mark_price TEXT NOT NULL, return_rate TEXT NOT NULL, created_at TEXT NOT NULL,
                    PRIMARY KEY(run_id, bar_time), FOREIGN KEY(run_id) REFERENCES strategy_runs(id)
                );
                CREATE INDEX IF NOT EXISTS idx_strategy_runs_owner
                    ON strategy_runs(owner_id, updated_at);
                CREATE INDEX IF NOT EXISTS idx_strategy_fills_owner
                    ON strategy_fills(owner_id, executed_at);
                CREATE INDEX IF NOT EXISTS idx_strategy_external_fills_owner
                    ON strategy_external_fills(owner_id, executed_at);
                CREATE UNIQUE INDEX IF NOT EXISTS idx_strategy_active_external_symbol
                    ON strategy_runs(owner_id, account_id, symbol)
                    WHERE environment<>'platform_sim' AND status IN ('active','paused');
            """)
            ensure_manual_fills(connection)
            columns = {row[1] for row in connection.execute("PRAGMA table_info(strategy_runs)")}
            for name, default in (
                ("max_position", "0.95"),
                ("max_participation", "0.01"),
                ("stop_loss", "0"),
                ("take_profit", "0"),
                ("exit_pending", "0"),
                ("needs_reanchor", "0"),
                ("demo_auto", "0"),
                ("execution_not_before", "0"),
            ):
                if name not in columns:
                    connection.execute(
                        f"ALTER TABLE strategy_runs ADD COLUMN {name} TEXT NOT NULL "
                        f"DEFAULT '{default}'"
                    )
            if "demand_until" not in columns:
                connection.execute(
                    "ALTER TABLE strategy_runs ADD COLUMN demand_until REAL NOT NULL DEFAULT 0"
                )
            if "behavior_position_limit_bps" not in columns:
                connection.execute(
                    "ALTER TABLE strategy_runs ADD COLUMN behavior_position_limit_bps INTEGER"
                )
            release_columns = {
                row[1] for row in connection.execute("PRAGMA table_info(strategy_releases)")
            }
            if "published" not in release_columns:
                connection.execute(
                    "ALTER TABLE strategy_releases ADD COLUMN published INTEGER NOT NULL DEFAULT 1"
                )
            signal_columns = {
                row[1] for row in connection.execute("PRAGMA table_info(strategy_signals)")
            }
            for name in ("side", "quantity", "reference_price"):
                if name not in signal_columns:
                    connection.execute(f"ALTER TABLE strategy_signals ADD COLUMN {name} TEXT")
