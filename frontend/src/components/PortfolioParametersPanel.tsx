import { RotateCcw } from 'lucide-react'
import type { BaseCurrency, Strategy } from '../types'

interface Props {
  strategy: Strategy | null
  values: Record<string, number | string | boolean>
  capital: number
  baseCurrency: BaseCurrency
  commission: number
  slippage: number
  spread: number
  rebalance: string
  cashBuffer: number
  maxAssetWeight: number
  volatilityTarget: number
  minimumMaxAssetWeight: number
  onValue: (key: string, value: number | string | boolean) => void
  onCapital: (value: number) => void
  onCommission: (value: number) => void
  onSlippage: (value: number) => void
  onSpread: (value: number) => void
  onRebalance: (value: string) => void
  onCashBuffer: (value: number) => void
  onMaxAssetWeight: (value: number) => void
  onVolatilityTarget: (value: number) => void
  onReset: () => void
}

const percentParameters = new Set([
  'rebalance_band', 'min_trade_rate', 'covariance_shrinkage', 'equity_target',
])

function percentValue(fraction: number) {
  return Number((fraction * 100).toPrecision(14))
}

function riskClass(risk?: Strategy['risk_level']) {
  return risk === '低' ? 'low' : risk === '中' ? 'medium' : 'high'
}

export function PortfolioParametersPanel(props: Props) {
  const strategy = props.strategy
  return <aside className="portfolio-parameters inspector-panel" aria-label="组合回测参数">
    <div className="inspector-header">
      <span className="inspector-header-title">组合参数</span>
      <button type="button" className="inspector-reset-btn" aria-label="恢复组合默认参数" onClick={props.onReset} title="恢复默认参数"><RotateCcw size={13} /></button>
    </div>

    <div className="inspector-scroll">
      {strategy ? <section className="inspector-section inspector-strategy-hero">
        <div className="strategy-meta-line">
          <span className="strategy-category">组合模型</span>
          <span className={`risk-dot ${riskClass(strategy.risk_level)}`}><i aria-hidden="true" />{strategy.risk_level}风险</span>
        </div>
        <strong className="portfolio-hero-name">{strategy.name}</strong>
        <div className="strategy-description portfolio-parameter-summary">
          <p>{strategy.description}</p>
          <small>适用 · {strategy.suitable_for}</small>
        </div>
      </section> : null}

      <details className="inspector-group form-section" open>
        <summary><span>资金与成本</span></summary>
        <div className="prop-list">
          <label className="prop-row">
            <span className="prop-label">初始资金 <small>{props.baseCurrency}</small></span>
            <span className="prop-control">
              <input type="number" min={1000} step={10000} value={props.capital} onChange={(event) => props.onCapital(Number(event.target.value))} />
            </span>
          </label>
          <label className="prop-row">
            <span className="prop-label">手续费率</span>
            <span className="prop-control prop-unit">
              <input type="number" min={0} max={10} step={0.01} value={percentValue(props.commission)} onChange={(event) => props.onCommission(Number(event.target.value) / 100)} />
              <em>%</em>
            </span>
          </label>
          <label className="prop-row">
            <span className="prop-label">滑点率</span>
            <span className="prop-control prop-unit">
              <input type="number" min={0} max={10} step={0.01} value={percentValue(props.slippage)} onChange={(event) => props.onSlippage(Number(event.target.value) / 100)} />
              <em>%</em>
            </span>
          </label>
          <label className="prop-row">
            <span className="prop-label">买卖价差</span>
            <span className="prop-control prop-unit">
              <input type="number" min={0} max={10} step={0.01} value={percentValue(props.spread)} onChange={(event) => props.onSpread(Number(event.target.value) / 100)} />
              <em>%</em>
            </span>
          </label>
        </div>
      </details>

      <details className="inspector-group form-section" open>
        <summary><span>再平衡与风控</span></summary>
        <div className="prop-list">
          <label className="prop-row">
            <span className="prop-label">再平衡频率</span>
            <span className="prop-control">
              <select value={props.rebalance} onChange={(event) => props.onRebalance(event.target.value)}>
                <option value="monthly">每月</option>
                <option value="quarterly">每季度</option>
                <option value="yearly">每年</option>
              </select>
            </span>
          </label>
          <label className="prop-row">
            <span className="prop-label">现金缓冲</span>
            <span className="prop-control prop-unit">
              <input type="number" min={0} max={49} step={1} value={percentValue(props.cashBuffer)} onChange={(event) => props.onCashBuffer(Number(event.target.value) / 100)} />
              <em>%</em>
            </span>
          </label>
          <label className="prop-row">
            <span className="prop-label">单资产上限</span>
            <span className="prop-control prop-unit">
              <input type="number" min={percentValue(props.minimumMaxAssetWeight)} max={100} step={1} value={percentValue(props.maxAssetWeight)} onChange={(event) => props.onMaxAssetWeight(Number(event.target.value) / 100)} />
              <em>%</em>
            </span>
          </label>
          <label className="prop-row">
            <span className="prop-label">目标波动 <small>0关闭</small></span>
            <span className="prop-control prop-unit">
              <input type="number" min={0} max={100} step={1} value={percentValue(props.volatilityTarget)} onChange={(event) => props.onVolatilityTarget(Number(event.target.value) / 100)} />
              <em>%</em>
            </span>
          </label>
        </div>
      </details>

      <details className="inspector-group form-section portfolio-strategy-params" open>
        <summary><span>当前策略参数</span></summary>
        {strategy?.parameters.length ? (
          <div className="prop-list">
            {strategy.parameters.map((parameter) => {
              const isPercent = percentParameters.has(parameter.key)
              const raw = props.values[parameter.key] ?? parameter.default
              const value = isPercent ? percentValue(Number(raw)) : raw
              const minimum = parameter.minimum == null ? undefined : isPercent ? percentValue(parameter.minimum) : parameter.minimum
              const maximum = parameter.maximum == null ? undefined : isPercent ? percentValue(parameter.maximum) : parameter.maximum
              const step = parameter.step == null ? undefined : isPercent ? percentValue(parameter.step) : parameter.step
              return <label className="prop-row" key={parameter.key}>
                <span className="prop-label">{parameter.label}{parameter.help ? <i className="prop-help" title={parameter.help}>?</i> : null}</span>
                <span className={`prop-control ${isPercent ? 'prop-unit' : ''}`}>
                  {parameter.kind === 'boolean' ? <input type="checkbox" checked={Boolean(raw)} onChange={(event) => props.onValue(parameter.key, event.target.checked)} />
                    : parameter.kind === 'select' ? <select value={String(raw)} onChange={(event) => props.onValue(parameter.key, event.target.value)}>{parameter.options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
                      : <><input type="number" value={Number(value)} min={minimum} max={maximum} step={step} onChange={(event) => props.onValue(parameter.key, isPercent ? Number(event.target.value) / 100 : Number(event.target.value))} />{isPercent ? <em>%</em> : null}</>}
                </span>
              </label>
            })}
          </div>
        ) : <div className="empty-inline">该策略使用组合成分中的目标权重</div>}
      </details>

      <section className="inspector-section">
        <details className="engine-meta-details portfolio-methodology">
          <summary>回测计算口径</summary>
          <div className="engine-meta-body">
            <ul><li>各资产按共同交易日期对齐。</li><li>交易在再平衡日开盘价成交。</li><li>风险平价只使用当时可知的历史数据。</li><li>目标波动率只降低暴露，不加杠杆。</li></ul>
          </div>
        </details>
      </section>
    </div>
  </aside>
}
