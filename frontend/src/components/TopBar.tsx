import { supportsHuggingFaceHistory, supportsMinuteBars } from '../marketSupport'
import { SupervisorWalletSettings } from './SupervisorWalletSettings'
import { SupervisorStatusButton } from './SupervisorStatusButton'
import { useEffect, useRef, useState } from 'react'
import { Activity, BarChart3, Bell, CandlestickChart, Clock3, History, Play, Settings2, X } from 'lucide-react'
import type { Adjustment, Asset, BaseCurrency, DataSource, Interval } from '../types'
import { AISettings } from './AISettings'
import { AppearanceSettings } from './AppearanceSettings'
import { ExchangeAccountSettings } from './ExchangeAccountSettings'

interface Props {
  asset: Asset | null
  interval: Interval
  source: DataSource
  chartType: 'candles' | 'line'
  mode: 'single' | 'portfolio' | 'research' | 'quantjudge'
  loading: boolean
  baseCurrency: BaseCurrency
  adjustment: Adjustment
  onInterval: (interval: Interval) => void
  onSource: (source: DataSource) => void
  onChartType: (type: 'candles' | 'line') => void
  onHistory: () => void
  onRun: () => void
  onBaseCurrency: (currency: BaseCurrency) => void
  onAdjustment: (adjustment: Adjustment) => void
  onAlerts: () => void
  onSystemStatus: () => void
  unreadAlerts: number
}

const intervals: Array<{ value: Interval; label: string }> = [
  { value: '1m', label: '1分' },
  { value: '5m', label: '5分' },
  { value: '15m', label: '15分' },
  { value: '1h', label: '1时' },
  { value: '4h', label: '4时' },
  { value: '1d', label: '日' },
  { value: '1wk', label: '周' },
]

export function TopBar(props: Props) {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const settingsTrigger = useRef<HTMLButtonElement>(null)
  const settingsPanel = useRef<HTMLDivElement>(null)
  const closeSettings=()=>{setSettingsOpen(false);settingsTrigger.current?.focus()}
  useEffect(() => {
    if (!settingsOpen) return
    settingsPanel.current?.querySelector<HTMLElement>('button,select,input')?.focus()
    const close = (event: KeyboardEvent) => {
      const focusedDialog = document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')
      if (event.defaultPrevented || (focusedDialog && focusedDialog !== settingsPanel.current)) return
      if (event.key === 'Escape') {
        event.preventDefault()
        setSettingsOpen(false)
        settingsTrigger.current?.focus()
      }
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [settingsOpen])
  return (
    <header className="topbar">
      <div className="symbol-block">
        <strong>{props.mode === 'portfolio' ? '多资产组合' : props.mode === 'research' ? '策略实验室' : props.mode === 'quantjudge' ? '策略市场' : (props.asset?.symbol ?? '—')}</strong>
        <span>{props.mode === 'portfolio' ? '组合策略实验室' : props.mode === 'research' ? `${props.asset?.symbol ?? '当前标的'} · 开发 / 验证` : props.mode === 'quantjudge' ? '可验证 Agent 市场' : props.asset?.name}</span>
        {props.mode === 'single' || props.mode === 'portfolio' ? <em>{props.mode === 'portfolio' ? props.baseCurrency : (props.asset?.currency ?? props.baseCurrency)}</em> : null}
      </div>
      <div className="toolbar-spacer" />
      <SupervisorStatusButton />
      <button className="icon-button system-status-trigger" aria-label="系统状态" title="系统状态与能力" onClick={props.onSystemStatus}><Activity size={17} /></button>
      {props.mode === 'portfolio' ? <label className="source-select">
        <span>周期</span>
        <select aria-label="组合K线周期" value={props.interval} disabled={props.loading}
          onChange={event => props.onInterval(event.target.value as Interval)}>
          {intervals.map(item => <option key={item.value} value={item.value}>{item.label}线</option>)}
        </select>
      </label> : null}
      {props.mode === 'single' ? (
        <>
          <div className="segmented compact" aria-label="K线周期">
            {intervals.filter((item) => supportsMinuteBars(props.asset) || !['1m', '5m'].includes(item.value)).map((item) => (
              <button key={item.value} aria-pressed={props.interval === item.value} className={props.interval === item.value ? 'is-active' : ''} onClick={() => props.onInterval(item.value)}>
                {item.label}
              </button>
            ))}
          </div>
          <div className="segmented compact" aria-label="图表类型">
            <button aria-label="K线图" aria-pressed={props.chartType === 'candles'} className={props.chartType === 'candles' ? 'is-active' : ''} onClick={() => props.onChartType('candles')} title="K线">
              <CandlestickChart size={15} />
            </button>
            <button aria-label="折线图" aria-pressed={props.chartType === 'line'} className={props.chartType === 'line' ? 'is-active' : ''} onClick={() => props.onChartType('line')} title="折线">
              <BarChart3 size={15} />
            </button>
          </div>
        </>
      ) : null}
      {props.mode !== 'quantjudge' ? <label className="source-select">
        <span>数据</span>
        <select aria-label="行情数据源" disabled={props.mode === 'portfolio' && props.loading} value={props.source} onChange={(event) => props.onSource(event.target.value as DataSource)}>
          <option value="auto">自动真实数据</option>
          <option value="yahoo">广覆盖行情</option>
          <option value="binance" disabled={props.mode === 'portfolio' || props.asset?.asset_class !== 'crypto'}>加密货币</option>
          <option value="baostock" disabled={props.mode !== 'single' || props.asset?.symbol !== '300750.SZ' || !['5m','15m','1h'].includes(props.interval)}>宁德时代长历史（待核验，仅看图）</option>
          <option value="huggingface" disabled={(props.mode !== 'single' && props.mode !== 'research') || !supportsHuggingFaceHistory(props.asset, props.interval)}>A股历史与回测（Hugging Face）</option>
          <option value="demo">演示数据</option>
        </select>
      </label> : null}
      {props.mode !== 'quantjudge' ? <><button className="icon-button" aria-label="回测历史" onClick={event => { event.currentTarget.focus(); props.onHistory() }} title="回测历史"><History size={16} /></button>
      <button className="icon-button alert-button" aria-label={`提醒中心${props.unreadAlerts > 0 ? `，${props.unreadAlerts} 条未读` : ''}`} onClick={event => { event.currentTarget.focus(); props.onAlerts() }} title="提醒中心"><Bell size={16} />{props.unreadAlerts > 0 ? <em>{Math.min(99, props.unreadAlerts)}</em> : null}</button></> : null}
      <button ref={settingsTrigger} className="icon-button" aria-label="本地设置" title="外观与 AI 设置" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((open) => !open)}><Settings2 size={16} /></button>
      {props.mode !== 'research' && props.mode !== 'quantjudge' ? <button className="run-button" disabled={props.loading} onClick={props.onRun}>
        {props.loading ? <Clock3 size={15} className="spin" /> : <Play size={15} fill="currentColor" />}
        {props.loading ? '计算中' : '运行回测'}
      </button> : null}
      {settingsOpen ? (
        <div ref={settingsPanel} className="settings-popover" role="dialog" aria-label="本地设置">
          <div><strong>本地研究设置</strong><button className="settings-close" aria-label="关闭本地设置" onClick={closeSettings}><X size={16} /></button></div>
          <AppearanceSettings /><details><summary>Supervisor 账户与私钥</summary><SupervisorWalletSettings /></details>
          <details><summary>AI 服务配置</summary><AISettings /></details>
          <details><summary>交易所账户连接</summary><ExchangeAccountSettings /></details>
          <label><span>组合基准币种</span><select value={props.baseCurrency} onChange={(event) => props.onBaseCurrency(event.target.value as BaseCurrency)}><option value="CNY">CNY 人民币</option><option value="USD">USD 美元</option><option value="USDT">USDT</option></select></label>
          <label><span>复权方式</span><select value={props.adjustment} onChange={(event) => props.onAdjustment(event.target.value as Adjustment)}><option value="auto">自动（前复权）</option><option value="raw">不复权</option><option value="forward">前复权</option><option value="backward">后复权</option></select></label>
          <p>K线始终显示标的原始报价币种；组合回测换算使用历史汇率。演示数据只会在手动选择时启用。</p>
          <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">图表由 TradingView Lightweight Charts™ 提供</a>
        </div>
      ) : null}
    </header>
  )
}
