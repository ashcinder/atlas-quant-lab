from __future__ import annotations

from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, model_validator

from app.models import CustomStrategySpec

Market = Literal["CRYPTO", "US", "CN"]
Environment = Literal["platform_sim", "exchange_test", "live"]
RunStatus = Literal["draft", "active", "paused", "stopped", "error"]


class ReleaseCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=80)
    source_kind: Literal["builtin", "custom", "private_runner", "python"]
    strategy_id: str = Field(min_length=1, max_length=64)
    params: dict[str, Any] = Field(default_factory=dict)
    custom_strategy: CustomStrategySpec | None = None
    python_source: str | None = Field(default=None, max_length=16_384)
    markets: list[Market] = Field(min_length=1, max_length=3)
    description: str = Field(default="", max_length=300)
    published: bool = True
    source_visibility: Literal["private", "public"] = "private"
    execution_mode: Literal["candles", "quote_probe", "private_runner"] = "candles"
    runner_public_key: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    code_commitment: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    lab_strategy_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    lab_revision: int | None = Field(default=None, ge=1)
    lab_run_id: str | None = Field(default=None, max_length=64)

    @model_validator(mode="after")
    def valid_source(self):
        if any(
            value is not None
            for value in (self.lab_strategy_id, self.lab_revision, self.lab_run_id)
        ):
            raise ValueError("策略实验室已统一为RQAlpha历史回测，旧协议草稿不再创建运行版本")
        if self.source_kind == "python":
            if (
                not self.python_source
                or self.params
                or self.execution_mode != "candles"
                or self.strategy_id != "python_bounded"
            ):
                raise ValueError("Python运行要求python_bounded及受限源码，不接受额外参数")
        elif self.python_source is not None:
            raise ValueError("只有Python版本可携带源码")
        if self.source_kind == "private_runner":
            if (
                self.execution_mode != "private_runner"
                or not self.runner_public_key
                or not self.code_commitment
                or self.custom_strategy
                or self.params
                or self.markets != ["CRYPTO"]
            ):
                raise ValueError("私有执行仅登记公钥与代码承诺，不接收规则或参数；市场为CRYPTO")
        elif (
            self.execution_mode == "private_runner"
            or self.runner_public_key
            or self.code_commitment
        ):
            raise ValueError("私有执行元数据只能用于private_runner")
        if (self.source_kind == "custom") != (self.custom_strategy is not None):
            raise ValueError("自定义发布必须包含且只能包含一份规则快照")
        if self.custom_strategy and self.custom_strategy.id != self.strategy_id:
            raise ValueError("策略 ID 与规则快照不一致")
        self.markets = list(dict.fromkeys(self.markets))
        return self


class SubscriptionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    release_id: str


class AccountLink(BaseModel):
    model_config = ConfigDict(extra="forbid")
    manual_account_id: str | None = None


class RunCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    release_id: str
    subscription_id: str | None = None
    demo_auto: bool = False
    account_id: str | None = None
    market: Market
    environment: Environment = "platform_sim"
    symbol: str = Field(min_length=1, max_length=32, pattern=r"^[A-Za-z0-9.=_/-]+$")
    interval: Literal["15m", "1h", "4h", "1d", "1wk"] = "1d"
    initial_cash: Decimal = Field(gt=0, max_digits=24, decimal_places=8)
    commission_rate: Decimal = Field(default=Decimal("0.001"), ge=0, le=Decimal("0.1"))
    slippage_rate: Decimal = Field(default=Decimal("0.0005"), ge=0, le=Decimal("0.1"))
    max_position: Decimal = Field(default=Decimal("0.95"), gt=0, le=1)
    max_participation: Decimal = Field(default=Decimal("0.01"), gt=0, le=1)
    stop_loss: Decimal = Field(default=Decimal("0"), ge=0, lt=1)
    take_profit: Decimal = Field(default=Decimal("0"), ge=0, le=10)
    behavior_position_limit_bps: StrictInt | None = Field(default=None, ge=100, le=10_000)

    @model_validator(mode="after")
    def supported_market_rules(self):
        if self.demo_auto and self.environment != "exchange_test":
            raise ValueError("自动执行仅支持交易所测试账户")
        if self.market == "CN" and self.interval not in {"1d", "1wk"}:
            raise ValueError("A 股模拟第一版仅支持日线或周线，以保证 T+1 可卖规则")
        return self
