from __future__ import annotations

from fastapi import APIRouter, Query, Request

from app.config import ROOT_DIR
from app.private_runner import PrivateDecision, PrivateRunnerStore
from app.strategy_anchor import AnchorConfirm, AnchorPrepare, StrategyAnchorStore

from .models import (
    AccountLink,
    ReleaseCreate,
    RunCreate,
    SubscriptionCreate,
)
from .store import StrategyRuntimeStore


def runtime_router(store: StrategyRuntimeStore):
    router = APIRouter(tags=["strategy-runtime"])
    anchors = StrategyAnchorStore(store)
    private_runner = PrivateRunnerStore(store)

    @router.post("/api/v1/private-runner/signals")
    def private_signal(body: PrivateDecision):
        return private_runner.submit(body)

    def owner(request: Request):
        return request.state.user.id

    @router.get("/api/v1/strategy-releases/{identifier}/anchor")
    def anchor_status(identifier: str, request: Request):
        return anchors.status(owner(request), identifier)

    @router.post("/api/v1/strategy-releases/{identifier}/anchor/prepare")
    def anchor_prepare(identifier: str, body: AnchorPrepare, request: Request):
        return anchors.prepare(owner(request), identifier, body.address)

    @router.post("/api/v1/strategy-releases/{identifier}/anchor/confirm")
    def anchor_confirm(identifier: str, body: AnchorConfirm, request: Request):
        return anchors.confirm(owner(request), identifier, body.transaction_hash)

    @router.get("/api/v1/strategy-releases")
    def releases(request: Request, mine: bool | None = None):
        return store.list_releases(owner(request), mine)

    @router.post("/api/v1/strategy-releases/demo-example", status_code=201)
    def create_demo_example(request: Request):
        example = ROOT_DIR.parent / "strategy/examples/exchange-demo/release.json"
        body = ReleaseCreate.model_validate_json(example.read_text())
        return store.create_release(owner(request), body)

    @router.post("/api/v1/strategy-releases/quote-probe", status_code=201)
    def create_quote_probe(request: Request):
        example = ROOT_DIR.parent / "strategy/examples/quote-probe/release.json"
        return store.create_release(
            owner(request), ReleaseCreate.model_validate_json(example.read_text())
        )

    @router.post("/api/v1/strategy-releases", status_code=201)
    def create_release(body: ReleaseCreate, request: Request):
        return store.create_release(owner(request), body)

    @router.post("/api/v1/strategy-releases/{identifier}/publish")
    def publish_release(identifier: str, request: Request):
        return store.publish_release(owner(request), identifier)

    @router.put("/api/v1/trading/accounts/{identifier}/manual-link")
    def link_account(identifier: str, body: AccountLink, request: Request):
        return store.link_account(owner(request), identifier, body.manual_account_id)

    @router.post("/api/v1/trading/accounts/{identifier}/sync")
    def sync_account(identifier: str, request: Request):
        return store.sync_account(owner(request), identifier)

    @router.get("/api/v1/trading/accounts/{identifier}/assets")
    def account_assets(identifier: str, request: Request):
        return store.account_assets(owner(request), identifier)

    @router.get("/api/v1/strategy-subscriptions")
    def subscriptions(request: Request):
        return store.list_subscriptions(owner(request))

    @router.post("/api/v1/strategy-subscriptions", status_code=201)
    def subscribe(body: SubscriptionCreate, request: Request):
        return store.subscribe(owner(request), body.release_id)

    @router.delete("/api/v1/strategy-subscriptions/{identifier}")
    def unsubscribe(identifier: str, request: Request):
        return store.cancel_subscription(owner(request), identifier)

    @router.get("/api/v1/trading/accounts")
    def accounts(request: Request):
        return store.list_accounts(owner(request))

    @router.get("/api/v1/trading/runs")
    def runs(request: Request, market: str | None = None, environment: str | None = None):
        return store.list_runs(owner(request), market, environment)

    @router.post("/api/v1/trading/runs", status_code=201)
    def create_run(body: RunCreate, request: Request):
        return store.create_run(owner(request), body)

    @router.get("/api/v1/trading/runs/{identifier}")
    def run(identifier: str, request: Request):
        return store.get_run(owner(request), identifier, True)

    @router.post("/api/v1/trading/runs/{identifier}/{action}")
    def run_action(identifier: str, action: str, request: Request):
        if action == "tick":
            store.tick(owner(request), identifier)
            from app.demo_execution import execute_demo_signal

            execute_demo_signal(store, owner(request), identifier)
            return store.get_run(owner(request), identifier, True)
        return store.set_status(owner(request), identifier, action)

    @router.get("/api/v1/ledger/trades")
    def ledger(
        request: Request,
        market: str | None = None,
        environment: str | None = None,
        run_id: str | None = None,
        account_id: str | None = None,
        release_id: str | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        limit: int = Query(50, ge=1, le=200),
        offset: int = Query(0, ge=0),
    ):
        return store.ledger(
            owner(request),
            market,
            environment,
            run_id,
            account_id,
            release_id,
            date_from,
            date_to,
            limit,
            offset,
        )

    return router
