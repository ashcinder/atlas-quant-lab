import { BacktestPeriod } from './BacktestPeriod'
import { useEffect, useState } from 'react'
import { AlertTriangle, ChevronDown, RotateCcw } from 'lucide-react'
import type { Asset, FundamentalsResponse, Strategy } from '../types'
import { ParameterSweep } from './ParameterSweep'
import { FundamentalsPanel } from './FundamentalsPanel'

interface Props {
  enginePicker?: React.ReactNode
  savedPicker?: React.ReactNode
  standaloneRun?: boolean
  externalEngine?: boolean
  codeContext?: React.ReactNode
  releasePicker?: React.ReactNode
  releaseSelected?: boolean
  sweepContext?: Record<string, unknown>
  asset: Asset | null
  strategies: Strategy[]
  selectedId: string
  values: Record<string, number | string | boolean>
  start?: string
  end?: string
  onStart?: (value: string) => void
  onEnd?: (value: string) => void
  capital: number
  commission: number
  slippage: number
  spread: number
  maxPosition: number
  maxParticipation: number
  stopLoss: number
  takeProfit: number
  onStrategy: (id: string) => void
  onValue: (key: string, value: number | string | boolean) => void
  onCapital: (value: number) => void
  onCommission: (value: number) => void
  onSlippage: (value: number) => void
  onSpread: (value: number) => void
  onMaxPosition: (value: number) => void
  onMaxParticipation: (value: number) => void
  onStopLoss: (value: number) => void
  onTakeProfit: (value: number) => void
  onReset: () => void
  fundamentals: FundamentalsResponse | null
  fundamentalsLoading: boolean
  fundamentalsError: string | null
  onFundamentals: (refresh?: boolean) => void
}

function riskClass(risk: Strategy['risk_level']): string {
  return risk === '低' ? 'low' : risk === '中' ? 'medium' : 'high'
}

export function StrategyPanel(props: Props) {
  const [view, setView] = useState<'strategy' | 'fundamentals'>('strategy')
  const selected = props.strategies.find((item) => item.id === props.selectedId)
  const { asset, onFundamentals } = props
  useEffect(() => {
    if (view === 'fundamentals') onFundamentals()
  }, [asset?.asset_class, asset?.symbol, onFundamentals, view])

  return (
    <aside className="strategy-panel inspector-panel">
      <div className="inspector-header">
        <div className="analysis-tabs" role="tablist" aria-label="分析侧栏">
          <button type="button" role="tab" aria-selected={view === 'strategy'} className={view === 'strategy' ? 'is-active' : ''} onClick={() => setView('strategy')}>策略参数</button>
          <button type="button" role="tab" aria-selected={view === 'fundamentals'} className={view === 'fundamentals' ? 'is-active' : ''} onClick={() => setView('fundamentals')}>金融指标</button>
        </div>
        {view === 'strategy' && !props.standaloneRun ? (
          <button type="button" className="inspector-reset-btn" onClick={props.onReset} title="恢复默认参数" aria-label="恢复默认参数"><RotateCcw size={13} /></button>
        ) : null}
      </div>

      {view === 'fundamentals' ? (
        <FundamentalsPanel asset={props.asset} data={props.fundamentals} loading={props.fundamentalsLoading} error={props.fundamentalsError} onLoad={props.onFundamentals} />
      ) : (
        <div className="inspector-scroll">
          {/* 1. Editorial Strategy Header & Inline Source Rows */}
          <section className="inspector-section inspector-strategy-hero">
            {!props.standaloneRun && !props.codeContext ? (
              <div className="strategy-select-wrap">
                {selected ? (
                  <div className="strategy-meta-line">
                    <span className="strategy-category">{selected.category}</span>
                    <span className={`risk-dot ${riskClass(selected.risk_level)}`}><i aria-hidden="true" />{selected.risk_level}风险</span>
                  </div>
                ) : null}
                <label className="sr-only-label" htmlFor="strategy-template-select">
                  策略模板{props.releaseSelected ? '（已选版本将覆盖此模板）' : ''}
                </label>
                <div className="select-shell strategy-title-select">
                  <select id="strategy-template-select" value={props.selectedId} onChange={(event) => props.onStrategy(event.target.value)}>
                    {props.strategies.map((strategy) => <option key={strategy.id} value={strategy.id}>{strategy.name} · {strategy.category}</option>)}
                  </select>
                  <ChevronDown size={14} aria-hidden="true" />
                </div>
                {selected ? (
                  <div className="strategy-description">
                    <p>{selected.description}</p>
                    <small>适用 · {selected.suitable_for}</small>
                    {selected.risk_level === '极高' ? <small className="danger-note"><AlertTriangle size={11} /> 仅用于尾部风险研究</small> : null}
                  </div>
                ) : null}
                {props.releaseSelected ? <small className="strategy-override-note">已选版本将覆盖内置模板</small> : null}
              </div>
            ) : null}

            <div className="prop-list prop-list-sources">
              {!props.standaloneRun && !props.codeContext && !props.externalEngine && props.releasePicker}
              {props.savedPicker}
            </div>
            {props.codeContext}
          </section>

          {props.standaloneRun ? null : <>
            {/* 2. Strategy Parameters — crisp right-aligned property rows */}
            <section className="inspector-section form-section strategy-params">
              <h3>参数</h3>
              {selected?.parameters.length ? (
                <div className="prop-list">
                  {selected.parameters.map((parameter) => (
                    <label className="prop-row" key={parameter.key}>
                      <span className="prop-label">
                        {parameter.label}
                        {parameter.help ? <i className="prop-help" title={parameter.help}>?</i> : null}
                      </span>
                      <span className="prop-control">
                        {parameter.kind === 'boolean' ? (
                          <input type="checkbox" checked={Boolean(props.values[parameter.key])} onChange={(event) => props.onValue(parameter.key, event.target.checked)} />
                        ) : parameter.kind === 'select' ? (
                          <select value={String(props.values[parameter.key])} onChange={(event) => props.onValue(parameter.key, event.target.value)}>
                            {parameter.options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                          </select>
                        ) : (
                          <input type="number" value={Number(props.values[parameter.key])} min={parameter.minimum ?? undefined} max={parameter.maximum ?? undefined} step={parameter.step ?? 1} onChange={(event) => props.onValue(parameter.key, Number(event.target.value))} />
                        )}
                      </span>
                    </label>
                  ))}
                </div>
              ) : (
                <div className="empty-inline">该策略没有额外参数</div>
              )}
            </section>

            {/* 3. Range & Parameter Sweep — flush action rows, zero card chrome */}
            <section className="inspector-section inspector-actions-section">
              <div className="backtest-time-controls">
                <BacktestPeriod start={props.start ?? ''} end={props.end ?? ''} onApply={(start, end) => { props.onStart?.(start); props.onEnd?.(end) }} />
              </div>
              {!props.externalEngine && selected && props.sweepContext && !props.releaseSelected && (
                <ParameterSweep
                  key={selected.id}
                  disabled={!asset}
                  fields={selected.parameters.filter(p => p.kind === 'number' || p.kind === 'integer').map(p => ({ key: `params.${p.key}`, label: p.label, value: Number(props.values[p.key] ?? p.default), min: p.minimum ?? undefined, max: p.maximum ?? undefined, integer: p.kind === 'integer' }))}
                  payload={{ ...props.sweepContext, strategy_id: selected.id, params: props.values }}
                  onApply={values => Object.entries(values).forEach(([key, value]) => props.onValue(key.replace(/^params\./, ''), value))}
                />
              )}
            </section>

            {/* 4. Capital & Costs — collapsible flush property ledger */}
            <details className="inspector-group form-section" open>
              <summary><span>资金与成本</span></summary>
              <div className="prop-list">
                <label className="prop-row">
                  <span className="prop-label">初始资金</span>
                  <span className="prop-control">
                    <input type="number" min={1000} step={10000} value={props.capital} onChange={(event) => props.onCapital(Number(event.target.value))} />
                  </span>
                </label>
                <label className="prop-row">
                  <span className="prop-label">手续费率</span>
                  <span className="prop-control prop-unit">
                    <input type="number" min={0} max={10} step={0.01} value={props.commission * 100} onChange={(event) => props.onCommission(Number(event.target.value) / 100)} />
                    <em>%</em>
                  </span>
                </label>
                <label className="prop-row">
                  <span className="prop-label">滑点率</span>
                  <span className="prop-control prop-unit">
                    <input type="number" min={0} max={10} step={0.01} value={props.slippage * 100} onChange={(event) => props.onSlippage(Number(event.target.value) / 100)} />
                    <em>%</em>
                  </span>
                </label>
                <label className="prop-row">
                  <span className="prop-label">买卖价差</span>
                  <span className="prop-control prop-unit">
                    <input type="number" min={0} max={10} step={0.01} value={props.spread * 100} onChange={(event) => props.onSpread(Number(event.target.value) / 100)} />
                    <em>%</em>
                  </span>
                </label>
              </div>
            </details>

            {/* 5. Position & Risk — collapsible flush property ledger */}
            <details className="inspector-group form-section" open>
              <summary><span>仓位与风控</span></summary>
              <div className="prop-list">
                <label className="prop-row">
                  <span className="prop-label">最大仓位</span>
                  <span className="prop-control prop-unit">
                    <input type="number" min={1} max={100} step={1} value={props.maxPosition * 100} onChange={(event) => props.onMaxPosition(Number(event.target.value) / 100)} />
                    <em>%</em>
                  </span>
                </label>
                <label className="prop-row">
                  <span className="prop-label">参与率上限</span>
                  <span className="prop-control prop-unit">
                    <input type="number" min={0.01} max={100} step={0.1} value={props.maxParticipation * 100} onChange={(event) => props.onMaxParticipation(Number(event.target.value) / 100)} />
                    <em>%</em>
                  </span>
                </label>
                <label className="prop-row">
                  <span className="prop-label">止损 <small>0关闭</small></span>
                  <span className="prop-control prop-unit">
                    <input type="number" min={0} max={99} step={0.5} value={props.stopLoss * 100} onChange={(event) => props.onStopLoss(Number(event.target.value) / 100)} />
                    <em>%</em>
                  </span>
                </label>
                <label className="prop-row">
                  <span className="prop-label">止盈 <small>0关闭</small></span>
                  <span className="prop-control prop-unit">
                    <input type="number" min={0} max={1000} step={1} value={props.takeProfit * 100} onChange={(event) => props.onTakeProfit(Number(event.target.value) / 100)} />
                    <em>%</em>
                  </span>
                </label>
              </div>
            </details>

            {/* 6. Execution Engine — collapsible quiet rows */}
            {props.enginePicker}
          </>}
        </div>
      )}
    </aside>
  )
}
