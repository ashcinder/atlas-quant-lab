"""Versioned rule strategies, subscriptions and durable paper-trading runs."""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import threading
from datetime import UTC, datetime, timedelta
from decimal import ROUND_DOWN, Decimal
from pathlib import Path
from typing import Any, Literal
from uuid import uuid4

import pandas as pd
from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StrictInt, model_validator

from app import browser_runtime
from app.compute_mode import browser_compute_enabled
from app.config import DB_PATH
from app.data.providers import ProviderError
from app.database import transaction
from app.models import CustomStrategySpec
from app.private_runner import PrivateDecision, PrivateRunnerStore
from app.python_strategy import compile_program, generate_python_targets
from app.strategies import generate_target_exposure, get_strategy
from app.strategies.catalog import validate_params
from app.strategies.custom import generate_custom_target
from app.strategies.schedule import contribution_schedule
from app.strategy_anchor import AnchorConfirm, AnchorPrepare, StrategyAnchorStore
from app.trade_facts import ensure_manual_fills

from ._strategy_runtime import common as _common
from ._strategy_runtime.common import _decimal as _decimal
from ._strategy_runtime.common import _iso as _iso
from ._strategy_runtime.common import _text as _text
from ._strategy_runtime.models import (
    AccountLink,
    Environment,
    Market,
    ReleaseCreate,
    RunCreate,
    RunStatus,
    SubscriptionCreate,
)
from ._strategy_runtime.router import runtime_router
from ._strategy_runtime.scheduler import StrategyRuntimeScheduler
from ._strategy_runtime.store import StrategyRuntimeStore

# Historical replays override this module's _now after importing the store.
_now = _common.utc_now
_common.clock = lambda: _now()


__all__ = [
    "annotations",
    "hashlib",
    "json",
    "os",
    "sqlite3",
    "threading",
    "UTC",
    "datetime",
    "timedelta",
    "ROUND_DOWN",
    "Decimal",
    "Path",
    "Any",
    "Literal",
    "uuid4",
    "pd",
    "APIRouter",
    "HTTPException",
    "Query",
    "Request",
    "BaseModel",
    "ConfigDict",
    "Field",
    "StrictInt",
    "model_validator",
    "DB_PATH",
    "ProviderError",
    "transaction",
    "CustomStrategySpec",
    "PrivateDecision",
    "PrivateRunnerStore",
    "browser_compute_enabled",
    "browser_runtime",
    "compile_program",
    "generate_python_targets",
    "generate_target_exposure",
    "get_strategy",
    "validate_params",
    "generate_custom_target",
    "contribution_schedule",
    "AnchorConfirm",
    "AnchorPrepare",
    "StrategyAnchorStore",
    "ensure_manual_fills",
    "StrategyRuntimeStore",
    "runtime_router",
    "StrategyRuntimeScheduler",
    "ReleaseCreate",
    "RunCreate",
    "SubscriptionCreate",
    "AccountLink",
    "Market",
    "Environment",
    "RunStatus",
]
