import { ChainOrderPanel } from './BkcControls'
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { AlertTriangle, BarChart3, ChevronDown, ChevronUp, ListOrdered, Maximize2, Minimize2, ShieldAlert } from 'lucide-react'
import './results-refinement.css'
import { formatMoney, formatNumber, formatPercent } from '../format'
import type { ResultsPanelMode } from '../storage'
import type { BacktestResult, PortfolioResult } from '../types'
import { LOCAL_SAVE_NOTICE } from '../compute/persistence'

const EquityChart = lazy(() =>
  import('./EquityChart').then((module) => ({ default: module.EquityChart })),
)

interface Props {
  active?: boolean
  result: BacktestResult | PortfolioResult | null
  loading: boolean
  panelMode: ResultsPanelMode
  onPanelMode: (mode: ResultsPanelMode) => void
  controls?: boolean
  proofAction?: ReactNode
  allowPublish?: boolean
}

const metricDefinitions = [
  ['total_return', '总收益', 'percent'],
  ['cagr', '年化收益', 'percent'],
  ['benchmark_return', '基准收益', 'percent'],
  ['max_drawdown', '最大回撤', 'percent'],
  ['sharpe', 'Sharpe', 'number'],
  ['sortino', 'Sortino', 'number'],
  ['annual_volatility', '年化波动', 'percent'],
  ['win_rate', '胜率', 'percent'],
] as const

const riskLabels: Record<string, string> = {
  var_95: 'VaR · 95% 在险价值', cvar_95: 'CVaR · 尾部风险', calmar: 'Calmar 比率',
  information_ratio: '信息比率', beta: 'Beta · 市场敏感度', profit_factor: '盈亏比',
  expectancy: '单笔期望盈亏', turnover: '换手率', average_exposure: '平均仓位',
  return_t_stat: '收益 t 统计量', return_p_value: '收益 p 值', fees_paid: '累计手续费',
}

const evaluationLabels: Record<string, string> = {
  return_capacity: '收益能力', risk_adjusted_efficiency: '风险收益效率',
  risk_control_stability: '风险控制与稳定性', market_adaptability: '市场适应性',
  backtest_live_consistency: '回测实盘一致性', strategy_purity: '策略纯度',
}

function resultCurrency(result: BacktestResult | PortfolioResult): string | null {
  if (result.valuation_currency) return result.valuation_currency
  if ('asset' in result) return result.asset.currency
  const currencies = new Set(result.assets.map((asset) => asset.currency))
  return currencies.size === 1 ? [...currencies][0] : null
}

const tradeTime = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })

export function ResultsPanel({ active = true, result, loading, panelMode, onPanelMode, controls = true, proofAction, allowPublish = true }: Props) {
  const [tab, setTab] = useState<'summary' | 'trades' | 'risk' | 'warnings'>('summary')
  const [tradePage, setTradePage] = useState({ runId: '', index: 0 })
  // Retain navigation and report actions across tab switches, without hidden charts or trade rows.
  if (!active && (!result || loading)) return null
  const metrics = result?.metrics ?? {}
  const tradeCount = metrics.trade_count ?? result?.trades.length ?? 0
  const visibleCount = result?.trades.length ?? 0
  const pages = Math.max(1, Math.ceil(visibleCount / 200))
  const page = tradePage.runId === result?.run_id ? Math.min(tradePage.index, pages - 1) : 0
  const pageTrades = active && tab === 'trades' ? result?.trades.slice(page * 200, (page + 1) * 200) ?? [] : []
  const currency = result ? resultCurrency(result) : null
  const money = (value: number | null | undefined) => currency ? formatMoney(value, currency) : formatNumber(value)
  return (
    <section className={`results-panel panel-${panelMode}`} aria-label="回测结果">
      <div className="result-tabs" role="tablist" aria-label="回测结果分类">
        <button role="tab" aria-selected={tab === 'summary'} className={tab === 'summary' ? 'is-active' : ''} onClick={() => setTab('summary')}><BarChart3 size={14} />概览</button>
        <button role="tab" aria-selected={tab === 'trades'} className={tab === 'trades' ? 'is-active' : ''} onClick={() => setTab('trades')}><ListOrdered size={14} />交易记录 <em>{result?.metrics.trade_count ?? result?.trades.length ?? 0}</em></button>
        <button role="tab" aria-selected={tab === 'risk'} className={tab === 'risk' ? 'is-active' : ''} onClick={() => setTab('risk')}><ShieldAlert size={14} />风险分析</button>
        <button role="tab" aria-selected={tab === 'warnings'} className={tab === 'warnings' ? 'is-active' : ''} onClick={() => setTab('warnings')}><AlertTriangle size={14} />可信度 <em>{result?.warnings.length ?? 0}</em></button>
        {controls ? <span className="result-panel-actions">
          {panelMode === 'maximized' ? <button aria-label="还原回测面板" onClick={() => onPanelMode('normal')} title="还原回测面板"><Minimize2 size={13} /></button> : <button aria-label="最大化回测面板" onClick={() => onPanelMode('maximized')} title="最大化回测面板"><Maximize2 size={13} /></button>}
          {panelMode === 'collapsed' ? <button aria-label="展开回测面板" onClick={() => onPanelMode('normal')} title="展开回测面板"><ChevronUp size={14} /></button> : <button aria-label="收起回测面板" onClick={() => onPanelMode('collapsed')} title="收起回测面板"><ChevronDown size={14} /></button>}
        </span> : null}
      </div>
      <div className="result-content" role="tabpanel">
        {!loading && result ? <div><p className="result-identity">当前结果：{result.strategy.name} · {result.data_source}{result.compute && ` · ${result.compute.execution_location === 'browser' ? '浏览器计算' : '平台保密计算'} · 未经 ZKP 验证`}{result.equity.length > 0 && ` · ${new Date(result.equity[0].time * 1000).toLocaleString()} — ${new Date(result.equity[result.equity.length - 1].time * 1000).toLocaleString()}`}</p>
          {allowPublish && (result.compute?.storage_status === 'local'
            ? <p className="result-storage-notice" role="status">{LOCAL_SAVE_NOTICE}</p>
            : <ChainOrderPanel key={result.run_id} kind="report" resourceId={result.run_id} />)}
          {proofAction}</div> : null}
        {loading ? <div className="result-loading" role="status" aria-live="polite"><span className="pulse-line" /><span>正在标准化行情、生成信号并逐笔撮合…</span></div> : null}
        {!loading && !result ? <div className="result-empty"><BarChart3 size={18} /><span>运行回测后，这里会显示收益、风险与逐笔交易。</span></div> : null}
        {active && !loading && result && tab === 'summary' ? (
          <div className="summary-grid">
            <div className="metrics-grid">
              {metricDefinitions.map(([key, label, kind]) => {
                const value = metrics[key]
                const display = kind === 'percent' ? formatPercent(value) : formatNumber(value)
                return <div className="metric-cell" key={key}><span>{label}</span><strong className={key === 'total_return' && (value ?? 0) < 0 ? 'negative' : ''}>{display}</strong></div>
              })}
            </div>
            <Suspense fallback={<div className="equity-chart chart-loading">加载权益曲线…</div>}>
              <EquityChart points={result.equity} />
            </Suspense>
            {'evaluation' in result && result.evaluation ? <section className="result-evaluation" aria-label="六维评价">
              <header><div><h3>六维评价</h3><small>evaluation_v1 · 缺数不补零</small></div><strong>{result.evaluation.total_score == null ? '总分不可计算' : `${result.evaluation.total_score} / 100`}</strong></header>
              <div>{result.evaluation.dimensions.map((item) => <article key={item.id}><span>{evaluationLabels[item.id] ?? item.id}</span><b>{item.score == null ? '不可评估' : `${item.score} / 100`}</b>{item.reason ? <small>{item.reason}</small> : null}</article>)}</div>
            </section> : null}
          </div>
        ) : null}
        {active && !loading && result && tab === 'trades' ? (
          <div className="table-scroll">
            {visibleCount > 0 && visibleCount < tradeCount && 'bar_count' in result ? <p>报告保留首笔和最近 {formatNumber(visibleCount - 1, 0)} 笔成交，共 {formatNumber(tradeCount, 0)} 笔计入统计。</p> : null}
            {pages > 1 ? <div className="result-trade-pages" aria-label="成交记录分页">
              <button type="button" disabled={page === 0} onClick={() => setTradePage({ runId: result.run_id, index: page - 1 })}>上一页</button>
              <span>{page + 1} / {pages}</span>
              <button type="button" disabled={page + 1 >= pages} onClick={() => setTradePage({ runId: result.run_id, index: page + 1 })}>下一页</button>
            </div> : null}
            <table><thead><tr><th>时间（本地）</th><th>方向</th><th>触发原因</th><th>成交价</th><th>数量</th><th>成交额（{currency ?? '币种未知'}）</th><th>费用</th><th>已实现盈亏</th></tr></thead>
              <tbody>{pageTrades.map((trade) => <tr key={trade.id}><td>{tradeTime.format(new Date(trade.time * 1000))}</td><td><span className={`side-tag ${trade.side}`}>{trade.side === 'buy' ? '买入' : '卖出'}</span></td><td title={trade.reason}>{trade.reason}</td><td>{formatNumber(trade.price, 4)}</td><td>{formatNumber(trade.quantity, 6)}</td><td>{money(trade.notional)}</td><td>{money(trade.fee)}</td><td className={(trade.realized_pnl ?? 0) >= 0 ? 'positive' : 'negative'}>{trade.realized_pnl == null ? '—' : money(trade.realized_pnl)}</td></tr>)}</tbody>
            </table>
          </div>
        ) : null}
        {active && !loading && result && tab === 'risk' ? (
          <div className="risk-grid">
            {Object.entries(metrics).filter(([key]) => ['var_95', 'cvar_95', 'calmar', 'information_ratio', 'beta', 'profit_factor', 'expectancy', 'turnover', 'average_exposure', 'return_t_stat', 'return_p_value', 'fees_paid'].includes(key)).map(([key, value]) => <div key={key}><span>{riskLabels[key] ?? key}</span><strong>{key.includes('var') || key.includes('exposure') ? formatPercent(value) : formatNumber(value)}</strong></div>)}
            {'risk_contribution' in result ? <div className="risk-contribution"><span>风险贡献</span>{Object.entries(result.risk_contribution).map(([symbol, value]) => <p key={symbol}><b>{symbol}</b><i style={{ width: `${Math.max(0, value * 100)}%` }} /><em>{formatPercent(value)}</em></p>)}</div> : null}
            {'correlation' in result ? <div className="correlation-table"><h3>资产相关性</h3><p>基于本次历史样本；“—”表示波动不足等原因导致无法定义。</p><div><table><thead><tr><th scope="col">资产</th>{Object.keys(result.correlation).map((symbol) => <th scope="col" key={symbol}>{symbol}</th>)}</tr></thead><tbody>{Object.entries(result.correlation).map(([symbol, values]) => <tr key={symbol}><th scope="row">{symbol}</th>{Object.keys(result.correlation).map((other) => <td key={other}>{formatNumber(values[other], 2)}</td>)}</tr>)}</tbody></table></div></div> : null}
          </div>
        ) : null}
        {active && !loading && result && tab === 'warnings' ? <div className="warning-list">{result.warnings.map((warning, index) => <div key={`${warning}-${index}`}><AlertTriangle size={15} /><span>{warning}</span></div>)}</div> : null}
      </div>
    </section>
  )
}
