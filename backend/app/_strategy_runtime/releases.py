from __future__ import annotations

import hashlib
import json
from typing import Any
from uuid import uuid4

from fastapi import HTTPException

from app.python_strategy import compile_program
from app.strategies import get_strategy
from app.strategies.catalog import validate_params

from .common import _iso
from .models import (
    ReleaseCreate,
)


class Releases:
    @staticmethod
    def _release(row):
        payload = dict(row)
        payload["markets"] = json.loads(payload["markets"])
        snapshot = json.loads(payload.pop("snapshot"))
        payload["execution_mode"] = snapshot.get("execution_mode", "candles")
        payload["params"] = snapshot.get("params", {})
        payload["custom_strategy"] = snapshot.get("custom_strategy")
        if snapshot.get("execution_mode") == "private_runner":
            payload["runner_public_key"] = snapshot["runner_public_key"]
            payload["code_commitment"] = snapshot["code_commitment"]
        payload["owned"] = False
        return payload

    def create_release(self, owner: str, request: ReleaseCreate):
        if request.source_kind == "builtin":
            try:
                strategy = get_strategy(request.strategy_id)
                params = validate_params(request.strategy_id, request.params)
            except (KeyError, ValueError) as exc:
                raise HTTPException(422, str(exc)) from exc
            if strategy.mode != "single":
                raise HTTPException(422, "第一版仅支持单资产策略")
            custom = None
        elif request.source_kind == "custom":
            params = {}
            custom = request.custom_strategy.model_dump(mode="json")
        else:
            params, custom = {}, None
        snapshot = {
            "params": params,
            "custom_strategy": custom,
            "execution_mode": request.execution_mode,
        }
        if request.source_kind == "python":
            try:
                snapshot["python_program"] = compile_program(request.python_source)
                snapshot["python_source"] = request.python_source
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
        if request.source_kind == "private_runner":
            snapshot = {
                "execution_mode": "private_runner",
                "runner_public_key": request.runner_public_key,
                "code_commitment": request.code_commitment,
            }
        if request.source_visibility == "public":
            snapshot["source_visibility"] = "public"
        key = f"{request.source_kind}:{request.strategy_id}"
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            if request.lab_strategy_id:
                draft = connection.execute(
                    "SELECT * FROM lab_strategies WHERE id=? AND owner_id=?",
                    (request.lab_strategy_id, owner),
                ).fetchone()
                if (
                    draft is None
                    or draft["kind"] != "single_bounded"
                    or draft["language"] != "python"
                    or draft["revision"] != request.lab_revision
                    or draft["source"] != request.python_source
                ):
                    raise HTTPException(409, "运行版本必须使用当前已保存的单标的 Python 草稿")
                settings = json.loads(draft["settings"])
                if request.lab_run_id:
                    run = connection.execute(
                        """SELECT request_json FROM backtest_runs
                                               WHERE id=? AND owner_id=? AND lab_strategy_id=?""",
                        (request.lab_run_id, owner, draft["id"]),
                    ).fetchone()
                    saved = json.loads(run[0]).get("lab_snapshot", {}) if run else {}
                    if (
                        saved.get("settings") != settings
                        or saved.get("source_sha256")
                        != hashlib.sha256(request.python_source.encode()).hexdigest()
                    ):
                        raise HTTPException(409, "回测快照与当前草稿不一致")
                key = f"python:{draft['id']}"
                snapshot.update(
                    lab_strategy_id=draft["id"],
                    lab_revision=draft["revision"],
                    lab_settings=settings,
                    lab_run_id=request.lab_run_id,
                )
            return self._insert_release(
                connection,
                owner,
                key,
                request.name,
                request.source_kind,
                request.strategy_id,
                request.markets,
                request.description,
                request.published,
                snapshot,
            )

    def create_lab_portfolio_release(self, owner, job, snapshot):
        if snapshot.get("settings", {}).get("engine_id", "atlas_portfolio") != "atlas_portfolio":
            raise HTTPException(422, "此回测引擎暂不支持发布为平台持续模拟版本")
        key = f"multi_python:{job['strategy_id']}"
        snapshot = {
            **snapshot,
            "execution_mode": "portfolio_sim",
            "lab_strategy_id": job["strategy_id"],
            "lab_revision": job["revision"],
            "lab_run_id": job["id"],
        }
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            current = connection.execute(
                "SELECT revision FROM lab_strategies WHERE id=? AND owner_id=?",
                (job["strategy_id"], owner),
            ).fetchone()
            if current is None or current[0] != job["revision"]:
                raise HTTPException(409, "草稿已更新，请重新回测后创建版本")
            return self._insert_release(
                connection,
                owner,
                key,
                snapshot["name"],
                "multi_python",
                "lab_portfolio",
                ["CN"],
                "A 股多股 Python · 平台模拟",
                False,
                snapshot,
            )

    def _insert_release(
        self,
        connection,
        owner,
        key,
        name,
        source_kind,
        strategy_id,
        markets,
        description,
        published,
        snapshot,
    ):
        canonical = json.dumps(snapshot, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        digest = hashlib.sha256(canonical.encode()).hexdigest()
        row = (
            connection.execute(
                "SELECT * FROM strategy_releases WHERE owner_id=? AND "
                "strategy_key=? AND content_hash=? ORDER BY version DESC LIMIT 1",
                (owner, key, digest),
            ).fetchone()
            if snapshot.get("lab_strategy_id")
            else None
        )
        if row is None:
            version = connection.execute(
                "SELECT COALESCE(MAX(version),0)+1 FROM strategy_releases "
                "WHERE owner_id=? AND strategy_key=?",
                (owner, key),
            ).fetchone()[0]
            identifier = f"rel_{uuid4().hex[:18]}"
            connection.execute(
                "INSERT INTO strategy_releases "
                "(id,owner_id,strategy_key,name,version,source_kind,strategy_id,snapshot,markets,"
                "description,content_hash,created_at,published) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    identifier,
                    owner,
                    key,
                    name,
                    version,
                    source_kind,
                    strategy_id,
                    canonical,
                    json.dumps(markets),
                    description,
                    digest,
                    _iso(),
                    int(published),
                ),
            )
            row = connection.execute(
                "SELECT * FROM strategy_releases WHERE id=?", (identifier,)
            ).fetchone()
        result = self._release(row)
        self._lab_release_fields(result, snapshot)
        result["owned"] = True
        result.pop("owner_id", None)
        result.pop("strategy_key", None)
        return result

    @staticmethod
    def _lab_release_fields(result, snapshot):
        for field in ("lab_strategy_id", "lab_revision", "lab_run_id"):
            if snapshot.get(field) is not None:
                result[field] = snapshot[field]
        if result["source_kind"] == "multi_python":
            settings = snapshot["settings"]
            result.update(
                symbols=settings["symbols"],
                interval=settings["interval"],
                initial_capital=settings["initial_capital"],
                commission_rate=settings["commission_rate"],
                slippage_rate=settings["slippage_rate"],
            )

    def publish_release(self, owner: str, identifier: str):
        with self._connect() as connection:
            changed = connection.execute(
                "UPDATE strategy_releases SET published=1 WHERE id=? AND owner_id=?",
                (identifier, owner),
            ).rowcount
            if not changed:
                raise HTTPException(404, "策略版本不存在")
        return {"id": identifier, "published": True}

    def list_releases(self, owner: str, mine: bool | None = None):
        sql = "SELECT * FROM strategy_releases WHERE (owner_id=? OR published=1)"
        args: tuple[Any, ...] = (owner,)
        if mine is True:
            sql += " AND owner_id=?"
            args = (owner, owner)
        elif mine is False:
            sql += " AND owner_id<>?"
            args = (owner, owner)
        sql += " ORDER BY created_at DESC"
        with self._connect() as connection:
            rows = connection.execute(sql, args).fetchall()
        output = []
        for row in rows:
            item = self._release(row)
            item["owned"] = row["owner_id"] == owner
            if item["owned"] or item["source_kind"] == "multi_python":
                snapshot = json.loads(row["snapshot"])
                self._lab_release_fields(
                    item,
                    snapshot
                    if item["owned"]
                    else {
                        "settings": snapshot["settings"],
                    },
                )
            if not item["owned"]:
                item.pop("params", None)
                item.pop("custom_strategy", None)
            item.pop("owner_id", None)
            item.pop("strategy_key", None)
            item["proof_status"] = "unverified"
            with self._connect() as conn:
                if conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE name='cloud_proof_jobs'"
                ).fetchone():
                    job = conn.execute(
                        "SELECT status,proof_id FROM cloud_proof_jobs WHERE "
                        "release_id=? ORDER BY created_at DESC LIMIT 1",
                        (row["id"],),
                    ).fetchone()
                    if job:
                        item.update(proof_status=job["status"], proof_id=job["proof_id"])
            output.append(item)
        return output

    def backtest_release(self, owner, identifier):
        with self._connect() as conn:
            release = self._release_for(conn, identifier)
            subscribed = conn.execute(
                "SELECT 1 FROM strategy_subscriptions WHERE owner_id=? AND "
                "release_id=? AND status='active'",
                (owner, identifier),
            ).fetchone()
            if release["owner_id"] != owner and not subscribed:
                raise HTTPException(403, "只能回测自己开发或已订阅的策略")
            if release["source_kind"] in ("private_runner", "multi_python"):
                raise HTTPException(422, "此版本不支持单标的回测入口")
            return release["strategy_id"], json.loads(release["snapshot"])

    def _release_for(self, connection, identifier: str):
        row = connection.execute(
            "SELECT * FROM strategy_releases WHERE id=?", (identifier,)
        ).fetchone()
        if row is None:
            raise HTTPException(404, "策略版本不存在")
        return row

    def subscribe(self, owner: str, release_id: str):
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            release = self._release_for(connection, release_id)
            if not release["published"] and release["owner_id"] != owner:
                raise HTTPException(404, "策略版本尚未公开")
            existing = connection.execute(
                "SELECT * FROM strategy_subscriptions WHERE owner_id=? AND release_id=?",
                (owner, release_id),
            ).fetchone()
            # Paid version access must be backed by a verified native BKC order.
            # Existing subscribers keep their version entitlement when an offer is added.
            if not existing and release["owner_id"] != owner:
                tables = {
                    row[0]
                    for row in connection.execute(
                        "SELECT name FROM sqlite_master WHERE type='table' AND "
                        "name IN ('bkc_offers','bkc_orders')"
                    )
                }
                if tables != {"bkc_offers", "bkc_orders"}:
                    raise HTTPException(503, "BKC 支付服务未就绪，暂不可订阅")
                offer = connection.execute(
                    "SELECT 1 FROM bkc_offers WHERE release_id=?", (release_id,)
                ).fetchone()
                paid = connection.execute(
                    "SELECT 1 FROM bkc_orders WHERE owner_id=? AND "
                    "kind='subscription' AND resource_id=? AND status='confirmed'",
                    (owner, release_id),
                ).fetchone()
                if not offer:
                    raise HTTPException(409, "作者尚未设置 BKC 价格，暂不可订阅")
                if not paid:
                    raise HTTPException(402, "请先完成 BKC 支付并核验链上回执")
            if existing:
                if existing["status"] != "active":
                    connection.execute(
                        "UPDATE strategy_subscriptions SET status='active', "
                        "cancelled_at=NULL WHERE id=?",
                        (existing["id"],),
                    )
                identifier = existing["id"]
            else:
                identifier = f"sub_{uuid4().hex[:18]}"
                connection.execute(
                    "INSERT INTO strategy_subscriptions VALUES (?,?,?,'active',?,NULL)",
                    (identifier, owner, release_id, _iso()),
                )
        return self.get_subscription(owner, identifier)

    def get_subscription(self, owner: str, identifier: str):
        with self._connect() as connection:
            row = connection.execute(
                """SELECT s.*, r.name, r.version, r.markets, r.content_hash,
                          r.owner_id AS release_owner,r.strategy_key FROM strategy_subscriptions s
                   JOIN strategy_releases r ON r.id=s.release_id
                   WHERE s.id=? AND s.owner_id=?""",
                (identifier, owner),
            ).fetchone()
        if row is None:
            raise HTTPException(404, "订阅不存在")
        result = dict(row)
        result["markets"] = json.loads(result["markets"])
        result["owned_release"] = result.pop("release_owner") == owner
        with self._connect() as connection:
            newer = connection.execute(
                "SELECT id,version FROM strategy_releases WHERE owner_id=? AND strategy_key=? "
                "AND version>? AND published=1 ORDER BY version DESC LIMIT 1",
                (row["release_owner"], result["strategy_key"], result["version"]),
            ).fetchone()
        result["upgrade_release_id"] = newer["id"] if newer else None
        result["upgrade_version"] = newer["version"] if newer else None
        result.pop("strategy_key", None)
        result.pop("owner_id", None)
        return result

    def list_subscriptions(self, owner: str):
        with self._connect() as connection:
            ids = [
                row[0]
                for row in connection.execute(
                    "SELECT id FROM strategy_subscriptions WHERE owner_id=? "
                    "ORDER BY created_at DESC",
                    (owner,),
                )
            ]
        return [self.get_subscription(owner, identifier) for identifier in ids]

    def cancel_subscription(self, owner: str, identifier: str):
        with self._connect() as connection:
            cursor = connection.execute(
                "UPDATE strategy_subscriptions SET status='cancelled',cancelled_at=? "
                "WHERE id=? AND owner_id=?",
                (_iso(), identifier, owner),
            )
            if not cursor.rowcount:
                raise HTTPException(404, "订阅不存在")
            connection.execute(
                "UPDATE strategy_runs SET status='stopped',updated_at=? "
                "WHERE subscription_id=? AND owner_id=? "
                "AND status IN ('draft','active','paused','error')",
                (_iso(), identifier, owner),
            )
        return self.get_subscription(owner, identifier)
