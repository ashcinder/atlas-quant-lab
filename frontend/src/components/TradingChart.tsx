import { outsideBacktest } from '../backtestChart'
import { useChartHistory, type LoadChartHistory } from '../useChartHistory'
import './quant-controls.css'
import { indicatorCatalog, calculateChartIndicators, defaultIndicatorSettings, type IndicatorSettings } from '../chartIndicators'
import { IndicatorPicker } from './IndicatorPicker'
import { chartTheme } from '../theme'
import { userStorageKey } from '../storage'
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { SlidersHorizontal, Eye, EyeOff, Pause, Play, RotateCcw, StepForward, X } from 'lucide-react'
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  HistogramSeries,
  LineSeries,
  type MouseEventParams,
  type SeriesMarker,
  TickMarkType,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts'
import type { Bar, IndicatorPoint, Interval, Trade } from '../types'
import { formatNumber, formatPercent } from '../format'
import { bindChartTheme } from '../chartTheme'

interface Props {
  notice?: ReactNode
  sourceDetail?: string
  highlightStart?: number
  highlightEnd?: number
  bars: Bar[]
  indicators: Record<string, IndicatorPoint[]>
  trades: Trade[]
  chartType: 'candles' | 'line'
  interval: Interval
  source?: string
  datasetKey: string
  onLoadHistory?: LoadChartHistory
  lastBarTime?: number
  isStale?: boolean
  showVolume: boolean
  showMacd: boolean
  onShowVolume: (show: boolean) => void
  onShowMacd: (show: boolean) => void
}

interface ChartPayload {
  highlightStart?: number
  highlightEnd?: number
  bars: Bar[]
  indicators: Record<string, IndicatorPoint[]>
  trades: Trade[]
}

interface ChartBinding {
  update: (payload: ChartPayload, fit: boolean) => void
}

interface ReplayAccount {
  cash: number
  quantity: number
  trades: Trade[]
}

function timeValue(time: Time): number {
  if (typeof time === 'number') return time
  if (typeof time === 'string') return Math.floor(Date.parse(time) / 1000)
  return Math.floor(Date.UTC(time.year, time.month - 1, time.day) / 1000)
}

function axisTime(time: Time, tickMarkType: TickMarkType, interval: Interval) {
  const date = new Date(timeValue(time) * 1000)
  if (tickMarkType === TickMarkType.Year) return String(date.getFullYear())
  if (tickMarkType === TickMarkType.Month) return `${date.getMonth() + 1}月`
  if (interval === '1d' || interval === '1wk' || tickMarkType === TickMarkType.DayOfMonth) {
    return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`
  }
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function chartOptions(interval: Interval) {
  const theme = chartTheme()
  return {
    autoSize: true,
    layout: {
    background: { type: ColorType.Solid, color: theme.background },
    textColor: theme.text, fontSize: 13,
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    panes: { separatorColor: theme.border, separatorHoverColor: theme.text, enableResize: true },
    attributionLogo: false,
    },
    grid: {
      vertLines: { color: theme.border },
      horzLines: { color: theme.border },
    },
    rightPriceScale: { borderColor: theme.border, minimumWidth: 104, ticksVisible: true },
    timeScale: {
      borderColor: theme.border, borderVisible: true, ticksVisible: true, minimumHeight: 32,
      visible: true, timeVisible: true, secondsVisible: false, rightOffset: 8, fixLeftEdge: true,
      tickMarkFormatter: (time: Time, type: TickMarkType) => axisTime(time, type, interval),
    },
    localization: {
      locale: 'zh-CN',
      timeFormatter: (time: Time) => marketTime(timeValue(time)),
    },
    crosshair: {
      vertLine: { color: '#64748b', labelBackgroundColor: '#253140' },
      horzLine: { color: '#64748b', labelBackgroundColor: '#253140' },
    },
  }
}

function indicatorKeys(key: string) {
  if (key === 'boll') return ['boll_upper', 'boll_mid', 'boll_lower']
  if (key === 'kdj') return ['kdj', 'kdj_d', 'kdj_j']
  return [key]
}

function indicatorData(points: IndicatorPoint[] = []) {
  return points.filter((point) => point.value != null).map((point) => ({
    time: point.time as UTCTimestamp,
    value: point.value as number,
  }))
}

function marketTime(time?: number) {
  if (time == null || !Number.isFinite(time)) return '等待行情'
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(time * 1000))
}

// Trading sessions have gaps. Locate the visible candles without scanning
// the entire history on every pan or zoom.
function firstBarAtOrAfter(bars: Bar[], time: number) {
  let left = 0
  let right = bars.length
  while (left < right) {
    const mid = Math.floor((left + right) / 2)
    if (bars[mid].time < time) left = mid + 1
    else right = mid
  }
  return left
}

function rangeTime(time: number, interval: Interval) {
  const date = new Date(time * 1000)
  const day = `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`
  if (interval === '1d' || interval === '1wk') return day
  return `${day} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export const TradingChart = memo(function TradingChart({
  notice, sourceDetail, bars: currentBars, indicators, trades, chartType, interval, source, datasetKey, onLoadHistory, lastBarTime, isStale = false,
  showVolume, showMacd, onShowVolume, onShowMacd, highlightStart, highlightEnd,
}: Props) {
  const [replayDataset, setReplayDataset] = useState<string | null>(null)
  const replayMode = replayDataset === datasetKey
  const [missingReplay, setMissingReplay] = useState(false)
  const history = useChartHistory(currentBars, datasetKey, onLoadHistory, !replayMode)
  const bars = history.bars
  const loadHistory = history.load
  const loadHistoryRef = useRef<() => void>(() => {})
  useEffect(() => { loadHistoryRef.current = () => { void loadHistory(true) } }, [loadHistory])
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasWrapRef = useRef<HTMLDivElement>(null)
  const volumeCaptionRef = useRef<HTMLDivElement>(null)
  const macdCaptionRef = useRef<HTMLDivElement>(null)
  const timeStartRef = useRef<HTMLSpanElement>(null)
  const timeMiddleRef = useRef<HTMLSpanElement>(null)
  const timeEndRef = useRef<HTMLSpanElement>(null)
  const crosshairTimeRef = useRef<HTMLDivElement>(null)
  const bindingRef = useRef<ChartBinding | null>(null)
  const payloadRef = useRef<ChartPayload>({ bars: [], indicators: {}, trades: [] })
  const lastDatasetRef = useRef<string | null>(null)
  const lastBarCountRef = useRef(0)
  const [indicatorOpen, setIndicatorOpen] = useState(false)
  const [indicatorSettings, setIndicatorSettings] = useState<IndicatorSettings>(() => {
    const defaults = defaultIndicatorSettings()
    try {
      const saved = JSON.parse(localStorage.getItem(userStorageKey('atlas:indicators:v1')) || '{}')
      for (const spec of indicatorCatalog) {
        const value = saved.settings?.[spec.key]
        if (value && Number.isInteger(value.period) && value.period >= 0 && value.period <= 500 && /^#[0-9a-f]{6}$/i.test(value.color)) defaults[spec.key] = value
      }
    } catch { /* use defaults */ }
    return defaults
  })
  const [visibleIndicators, setVisibleIndicators] = useState(() => {
    try { const saved = JSON.parse(localStorage.getItem(userStorageKey('atlas:indicators:v1')) || '{}'); if (Array.isArray(saved.selected)) return new Set<string>(saved.selected.filter((key: string) => indicatorCatalog.some(x => x.key === key))) } catch { /* use defaults */ }
    return new Set(['sma20', 'sma50'])
  })
  useEffect(() => { try { localStorage.setItem(userStorageKey('atlas:indicators:v1'), JSON.stringify({ settings: indicatorSettings, selected: [...visibleIndicators] })) } catch { /* storage optional */ } }, [indicatorSettings, visibleIndicators])
  const [toolbarIndicators, setToolbarIndicators] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(userStorageKey('atlas:indicator-toolbar:v1')) || 'null')
      if (Array.isArray(saved)) return new Set<string>(saved.filter(key => ['volume', 'macd', ...indicatorCatalog.map(x => x.key)].includes(key)))
    } catch { /* default shortcuts */ }
    return new Set(['sma20', 'sma50', 'boll', 'volume', 'macd'])
  })
  useEffect(() => { try { localStorage.setItem(userStorageKey('atlas:indicator-toolbar:v1'), JSON.stringify([...toolbarIndicators])) } catch { /* storage optional */ } }, [toolbarIndicators])
  const toggleToolbarIndicator = (key: string) => setToolbarIndicators(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next })
  const calculated = useMemo(() => ({ ...indicators, ...calculateChartIndicators(bars, indicatorSettings) }), [bars, indicators, indicatorSettings])
  const [replayPlaying, setReplayPlaying] = useState(false)
  const [replayIndex, setReplayIndex] = useState(0)
  const [replayAccount, setReplayAccount] = useState<ReplayAccount>({ cash: 100_000, quantity: 0, trades: [] })
  const displayBars = useMemo(() => replayMode ? bars.slice(0, replayIndex + 1) : bars, [bars, replayIndex, replayMode])
  const replayTime = displayBars.at(-1)?.time ?? Number.POSITIVE_INFINITY
  const displayIndicators = useMemo(() => Object.fromEntries(Object.entries(calculated).map(([key, points]) => [key, replayMode ? points.filter((point) => point.time <= replayTime) : points])), [calculated, replayMode, replayTime])
  const displayTrades = useMemo(() => replayMode
    ? [...trades.filter((trade) => trade.time <= replayTime), ...replayAccount.trades]
    : trades, [replayAccount.trades, replayMode, replayTime, trades])
  const bindingKey = `${datasetKey}:${replayMode ? 'replay' : 'live'}`
  payloadRef.current = { bars: displayBars, indicators: displayIndicators, trades: displayTrades, highlightStart, highlightEnd }
  const latest = displayBars.at(-1)
  // Anchor inspection to time so prepending history cannot move it to another candle.
  // Replay orders and equity continue to use the replay cursor (latest).
  const [hoverTime, setHoverTime] = useState<number>()
  const hoverIndex = hoverTime == null ? -1 : firstBarAtOrAfter(displayBars, hoverTime)
  const inspecting = hoverTime != null && displayBars[hoverIndex]?.time === hoverTime
  const quoteIndex = inspecting ? hoverIndex : displayBars.length - 1
  const quote = displayBars[quoteIndex]
  const previousClose = displayBars[quoteIndex - 1]?.close
  const change = quote && previousClose ? quote.close / previousClose - 1 : undefined
  const changeClass = change == null ? undefined : change >= 0 ? 'positive' : 'negative'
  // calculateChartIndicators returns one point per bar, including null warmup samples.
  const indicatorValue = (key: string) => formatNumber(displayIndicators[key]?.[quoteIndex]?.value)
  const indicatorControls = indicatorCatalog.map(item => ({
    key: item.key,
    label: item.key.startsWith('sma') ? `MA${indicatorSettings[item.key].period}` : item.key.toUpperCase(),
  }))

  useEffect(() => {
    setReplayDataset(null)
    setMissingReplay(false)
    setReplayPlaying(false)
    setReplayIndex(0)
    setReplayAccount({ cash: 100_000, quantity: 0, trades: [] })
  }, [datasetKey])

  useEffect(() => {
    if (!replayMode || !replayPlaying) return
    const timer = window.setInterval(() => {
      setReplayIndex((current) => {
        if (current >= bars.length - 1) {
          setReplayPlaying(false)
          return current
        }
        return current + 1
      })
    }, 550)
    return () => window.clearInterval(timer)
  }, [bars.length, replayMode, replayPlaying])

  useEffect(() => {
    if (!replayMode || !Number.isFinite(replayTime)) return
    localStorage.setItem(userStorageKey(`atlas:replay:v1:${datasetKey}`), JSON.stringify({ replayIndex, replayTime, replayAccount }))
  }, [datasetKey, replayAccount, replayIndex, replayMode, replayTime])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const chart = createChart(container, chartOptions(interval))
    const releaseTheme = bindChartTheme(chart)
    let updateLineTheme = () => {}
    const refreshLineTheme = () => updateLineTheme()
    window.addEventListener('atlas-appearance-change', refreshLineTheme)
    const outside = (time: number) => outsideBacktest(time, payloadRef.current.highlightStart, payloadRef.current.highlightEnd)
    let setMainData: (nextBars: Bar[]) => void
    let setMarkers: (markers: SeriesMarker<Time>[]) => void

    if (chartType === 'candles') {
      const series = chart.addSeries(CandlestickSeries, {
        upColor: '#22c7a9', downColor: '#ff5a67', borderVisible: false,
        wickUpColor: '#22c7a9', wickDownColor: '#ff5a67', priceLineVisible: true,
      }, 0)
      const markerPlugin = createSeriesMarkers(series, [], { autoScale: true })
      setMainData = (nextBars) => series.setData(nextBars.map((bar) => ({
        time: bar.time as UTCTimestamp,
        open: bar.open, high: bar.high, low: bar.low, close: bar.close,
        ...(outside(bar.time) ? { color: "rgba(132,148,170,0.28)", wickColor: "rgba(132,148,170,0.35)", borderColor: "rgba(132,148,170,0.28)" } : {}),
      })))
      setMarkers = (markers) => markerPlugin.setMarkers(markers)
    } else {
      const series = chart.addSeries(LineSeries, { color: chartTheme().foreground, lineWidth: 2, priceLineVisible: true }, 0)
      const markerPlugin = createSeriesMarkers(series, [], { autoScale: true })
      updateLineTheme = () => series.applyOptions({ color: chartTheme().foreground })
      setMainData = (nextBars) => series.setData(nextBars.map((bar) => ({
        time: bar.time as UTCTimestamp, value: bar.close,
        color: outside(bar.time) ? "rgba(132,148,170,0.3)" : chartTheme().foreground,
      })))
      setMarkers = (markers) => markerPlugin.setMarkers(markers)
    }

    let nextPane = 1
    let volumePane = -1
    let macdPane = -1
    let setVolume: ((nextBars: Bar[]) => void) | undefined
    if (showVolume) {
      volumePane = nextPane++
      const volume = chart.addSeries(HistogramSeries, {
        title: 'VOL', priceFormat: { type: 'volume' }, priceScaleId: 'right', priceLineVisible: false, lastValueVisible: false,
      }, volumePane)
      setVolume = (nextBars) => volume.setData(nextBars.map((bar) => ({
        time: bar.time as UTCTimestamp,
        value: bar.volume,
        color: bar.close >= bar.open ? 'rgba(34,199,169,.45)' : 'rgba(255,90,103,.45)',
      })))
    }
    const overlaySetters = new Map<string, (points: IndicatorPoint[]) => void>()
    const addOverlay = (key: string, color: string, width: 1 | 2 = 1, group = key) => {
      if (!visibleIndicators.has(group)) return
      const series = chart.addSeries(LineSeries, {
        color, lineWidth: width, priceLineVisible: false, lastValueVisible: false,
      }, 0)
      overlaySetters.set(key, (points) => series.setData(indicatorData(points)))
    }
    for (const spec of indicatorCatalog.filter(x => !x.pane && x.key !== 'boll')) addOverlay(spec.key, indicatorSettings[spec.key].color, 2)
    for (const key of indicatorKeys('boll')) addOverlay(key, indicatorSettings.boll.color, 1, 'boll')

    let setMacd: ((nextIndicators: Record<string, IndicatorPoint[]>) => void) | undefined
    if (showMacd) {
      macdPane = nextPane++
      const macd = chart.addSeries(LineSeries, { title: 'MACD', color: '#7aa2f7', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, macdPane)
      const signal = chart.addSeries(LineSeries, { title: 'SIGNAL', color: '#f3b451', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, macdPane)
      const histogram = chart.addSeries(HistogramSeries, { title: 'HIST', priceLineVisible: false, lastValueVisible: false }, macdPane)
      setMacd = (nextIndicators) => {
        macd.setData(indicatorData(nextIndicators.macd))
        signal.setData(indicatorData(nextIndicators.macd_signal))
        histogram.setData((nextIndicators.macd_hist ?? []).filter((point) => point.value != null).map((point) => ({
          time: point.time as UTCTimestamp,
          value: point.value as number,
          color: (point.value as number) >= 0 ? 'rgba(34,199,169,.55)' : 'rgba(255,90,103,.55)',
        })))
      }
    }

    const extraPanes: number[] = []
    for (const spec of indicatorCatalog.filter(x => x.pane && visibleIndicators.has(x.key))) {
      const pane = nextPane++
      extraPanes.push(pane)
      indicatorKeys(spec.key).forEach((key, index) => {
        const series = chart.addSeries(LineSeries, { title: `${key.toUpperCase()}${spec.period ? ` (${indicatorSettings[spec.key].period})` : ''}`, color: index === 0 ? indicatorSettings[spec.key].color : index === 1 ? '#7aa2f7' : '#b68ce0', lineWidth: 1, priceLineVisible: false, lastValueVisible: true }, pane)
        overlaySetters.set(key, points => series.setData(indicatorData(points)))
        if (key === 'rsi') for (const price of [30, 70]) series.createPriceLine({ price, color: '#8899aa', lineWidth: 1, lineStyle: 2, axisLabelVisible: true })
      })
    }

    let previousFirst: number | undefined
    let updating = false
    const binding: ChartBinding = {
              update: (payload, fit) => {
        updating = true
        const range = chart.timeScale().getVisibleLogicalRange()
        const first = previousFirst
        const prepended = first == null ? 0 : payload.bars.filter(bar => bar.time < first).length
        setMainData(payload.bars)
        setVolume?.(payload.bars)
        overlaySetters.forEach((setter, key) => setter(payload.indicators[key] ?? []))
        setMacd?.(payload.indicators)
        setMarkers(payload.trades.map((trade) => ({
          time: trade.time as UTCTimestamp,
          position: trade.side === 'buy' ? 'belowBar' : 'aboveBar',
          color: trade.side === 'buy' ? '#22c7a9' : '#ff5a67',
          shape: trade.side === 'buy' ? 'arrowUp' : 'arrowDown',
        })))
        if (fit && payload.bars.length > 0) chart.timeScale().fitContent()
        else if (range && prepended) chart.timeScale().setVisibleLogicalRange({ from: range.from + prepended, to: range.to + prepended })
        previousFirst = payload.bars[0]?.time
        updating = false
      },
    }
    bindingRef.current = binding
    const initial = payloadRef.current
    binding.update(initial, initial.bars.length > 0)
    if (initial.bars.length > 0) lastDatasetRef.current = bindingKey
    lastBarCountRef.current = initial.bars.length
    const panes = chart.panes()
    panes[0]?.setStretchFactor(5)
    if (volumePane >= 0) panes[volumePane]?.setStretchFactor(1.15)
    if (macdPane >= 0) panes[macdPane]?.setStretchFactor(1.55)
    extraPanes.forEach(pane => panes[pane]?.setStretchFactor(1.55))

    const syncPaneCaptions = () => {
      const wrap = canvasWrapRef.current
      if (!wrap) return
      const wrapTop = wrap.getBoundingClientRect().top
      const place = (caption: HTMLDivElement | null, paneIndex: number) => {
        if (!caption || paneIndex < 0) return
        const paneElement = chart.panes()[paneIndex]?.getHTMLElement()
        if (paneElement) {
          const desiredTop = paneElement.getBoundingClientRect().top - wrapTop + 4
          const maximumTop = Math.max(3, wrap.clientHeight - 32 - caption.offsetHeight - 3)
          caption.style.transform = `translateY(${Math.min(Math.max(3, desiredTop), maximumTop)}px)`
        }
      }
      place(volumeCaptionRef.current, volumePane)
      place(macdCaptionRef.current, macdPane)
    }
    const resizeObserver = new ResizeObserver(() => requestAnimationFrame(syncPaneCaptions))
    resizeObserver.observe(container)
    container.addEventListener('pointerup', syncPaneCaptions)
    requestAnimationFrame(syncPaneCaptions)
    const syncVisibleTime = () => {
      const range = chart.timeScale().getVisibleRange()
      const payloadBars = payloadRef.current.bars
      const start = range ? timeValue(range.from) : payloadBars[0]?.time
      const end = range ? timeValue(range.to) : payloadBars.at(-1)?.time
      const first = start == null ? 0 : firstBarAtOrAfter(payloadBars, start)
      const last = end == null ? -1 : firstBarAtOrAfter(payloadBars, end + 1) - 1
      const middle = Math.floor((first + last) / 2)
      if (timeStartRef.current) timeStartRef.current.textContent = first <= last ? rangeTime(payloadBars[first].time, interval) : ''
      if (timeMiddleRef.current) timeMiddleRef.current.textContent = first < middle ? rangeTime(payloadBars[middle].time, interval) : ''
      if (timeEndRef.current) timeEndRef.current.textContent = first < last ? rangeTime(payloadBars[last].time, interval) : ''
    }
    chart.timeScale().subscribeVisibleTimeRangeChange(syncVisibleTime)
    requestAnimationFrame(syncVisibleTime)
    let previousFrom = chart.timeScale().getVisibleLogicalRange()?.from
    let gesture: { pointerId: number; x: number; y: number; requested: boolean } | null = null
    const nearStart = () => (chart.timeScale().getVisibleLogicalRange()?.from ?? Infinity) < 50
    const requestEarlier = () => {
      if (updating || !nearStart() || gesture?.requested) return
      if (gesture) gesture.requested = true
      loadHistoryRef.current()
    }
    const checkHistory = () => {
      const from = chart.timeScale().getVisibleLogicalRange()?.from
      if (gesture && previousFrom !== undefined && from !== undefined && from < previousFrom) requestEarlier()
      previousFrom = from
    }
    const startInteraction = (event: PointerEvent) => {
      if (event.button === 0) gesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, requested: false }
    }
    const finishInteraction = (event: PointerEvent) => {
      if (!gesture || gesture.pointerId !== event.pointerId) return
      // At the clamped edge the logical range may not move during a drag.
      const dx = event.clientX - gesture.x
      if (event.type === 'pointerup' && dx > 8 && dx > Math.abs(event.clientY - gesture.y)) requestEarlier()
      gesture = null
    }
    const wheelHistory = (event: WheelEvent) => {
      if (event.deltaX < 0 && Math.abs(event.deltaX) > Math.abs(event.deltaY)) requestEarlier()
    }
    container.addEventListener('pointerdown', startInteraction)
    window.addEventListener('pointerup', finishInteraction)
    window.addEventListener('pointercancel', finishInteraction)
    container.addEventListener('wheel', wheelHistory, { passive: true })
    chart.timeScale().subscribeVisibleLogicalRangeChange(checkHistory)

    const syncCrosshairTime = (param: MouseEventParams<Time>) => {
      const label = crosshairTimeRef.current
      if (!label || !param.point || param.time == null) {
        setHoverTime(undefined)
        return
      }
      const labelWidth = 150
      const priceScaleWidth = 104
      const idealLeft = param.point.x - labelWidth / 2
      const maxLeft = Math.max(5, container.clientWidth - priceScaleWidth - labelWidth - 5)
      setHoverTime(timeValue(param.time))
      label.style.left = `${Math.min(Math.max(5, idealLeft), maxLeft)}px`
    }
    chart.subscribeCrosshairMove(syncCrosshairTime)

    return () => {
      resizeObserver.disconnect()
      container.removeEventListener('pointerup', syncPaneCaptions)
      chart.timeScale().unsubscribeVisibleTimeRangeChange(syncVisibleTime)
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(checkHistory)
      container.removeEventListener('pointerdown', startInteraction)
      window.removeEventListener('pointerup', finishInteraction)
      window.removeEventListener('pointercancel', finishInteraction)
      container.removeEventListener('wheel', wheelHistory)
      chart.unsubscribeCrosshairMove(syncCrosshairTime)
      setHoverTime(undefined)
      bindingRef.current = null
      window.removeEventListener('atlas-appearance-change', refreshLineTheme)
      releaseTheme()
      chart.remove()
    }
  }, [bindingKey, chartType, interval, showMacd, showVolume, visibleIndicators, indicatorSettings])

  useEffect(() => {
    const fit = displayBars.length > 0 && (lastDatasetRef.current !== bindingKey || lastBarCountRef.current === 0)
    bindingRef.current?.update({ bars: displayBars, indicators: displayIndicators, trades: displayTrades, highlightStart, highlightEnd }, fit)
    if (displayBars.length > 0) lastDatasetRef.current = bindingKey
    lastBarCountRef.current = displayBars.length
  }, [bindingKey, displayBars, displayIndicators, displayTrades, highlightStart, highlightEnd])

  const toggleIndicator = (key: string) => {
    setVisibleIndicators((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const startReplay = (restart = false) => {
    if (bars.length < 50) return
    const stored = localStorage.getItem(userStorageKey(`atlas:replay:v1:${datasetKey}`))
    if (stored && !restart) {
      try {
        const session = JSON.parse(stored) as { replayIndex: number; replayTime?: number; replayAccount: ReplayAccount }
        // Older sessions only have an index. Newly prepended bars move that index.
        const index = session.replayTime == null
          ? Math.min(Math.max(40, session.replayIndex), bars.length - 1)
          : bars.findIndex(bar => bar.time === session.replayTime)
        if (index < 0) {
          setMissingReplay(true)
          return
        }
        setReplayIndex(index)
        setReplayAccount(session.replayAccount)
      } catch {
        setReplayIndex(Math.max(40, Math.floor(bars.length * 0.7)))
      }
    } else {
      setReplayIndex(Math.max(40, Math.floor(bars.length * 0.7)))
      setReplayAccount({ cash: 100_000, quantity: 0, trades: [] })
    }
    setMissingReplay(false)
    setReplayDataset(datasetKey)
    setReplayPlaying(false)
  }
  const stepReplay = () => setReplayIndex((current) => Math.min(bars.length - 1, current + 1))
  const placeReplayOrder = (side: 'buy' | 'sell') => {
    if (!latest || !replayMode) return
    setReplayAccount((current) => {
      const feeRate = 0.001
      const slippageRate = 0.0005
      const executionPrice = latest.close * (side === 'buy' ? 1 + slippageRate : 1 - slippageRate)
      const quantity = side === 'buy'
        ? current.cash * 0.25 / (executionPrice * (1 + feeRate))
        : current.quantity
      if (quantity <= 0) return current
      const notional = quantity * executionPrice
      const fee = notional * feeRate
      const slippageCost = quantity * Math.abs(executionPrice - latest.close)
      const cash = side === 'buy' ? current.cash - notional - fee : current.cash + notional - fee
      const position = side === 'buy' ? current.quantity + quantity : 0
      const trade: Trade = {
        id: 1_000_000 + current.trades.length, time: latest.time, side,
        reason: '历史回放手动交易', price: executionPrice, quantity,
        notional, fee, slippage_cost: slippageCost, position_after: position, cash_after: cash,
        realized_pnl: null,
      }
      return { cash, quantity: position, trades: [...current.trades, trade] }
    })
  }
  const isDemo = source?.startsWith('demo') ?? false
  const sourceDescription = sourceDetail ?? (source?.split(':')[0] === 'hf-ohlcv'
    ? `Hugging Face 历史快照 · 不复权\n当前图表末根K线：${marketTime(lastBarTime)}\n按已发布的历史范围查看与回测；零成交K线保留但不成交，跨除权日需结合公司行动解释。`
    : undefined)
  const replayEquity = replayAccount.cash + replayAccount.quantity * (latest?.close ?? 0)
  const extraPaneCount = Number(showVolume) + Number(showMacd)
    + indicatorCatalog.filter(item => item.pane && visibleIndicators.has(item.key)).length
  const minimumChartHeight = 280 + extraPaneCount * 95

  return (
    <section className="chart-workspace">
      {indicatorOpen && <IndicatorPicker toolbar={toolbarIndicators} onToolbar={toggleToolbarIndicator} selected={visibleIndicators} settings={indicatorSettings} onToggle={toggleIndicator} onSettings={setIndicatorSettings} onClose={() => setIndicatorOpen(false)} volume={showVolume} macd={showMacd} onVolume={onShowVolume} onMacd={onShowMacd} />}
      <div className="chart-legend">
        <button className="indicator-picker-trigger" aria-haspopup="dialog" onClick={() => setIndicatorOpen(true)}><SlidersHorizontal size={15} />金融指标<span>{visibleIndicators.size + Number(showVolume) + Number(showMacd)}</span></button>
        <div className="ohlc-row">
          <span>开 <b>{formatNumber(quote?.open)}</b></span>
          <span>高 <b>{formatNumber(quote?.high)}</b></span>
          <span>低 <b>{formatNumber(quote?.low)}</b></span>
          <span>收 <b className={changeClass}>{formatNumber(quote?.close)}</b></span>
          <span className={changeClass}>{formatPercent(change)}</span>
        </div>
        <div className="indicator-toggles">
          <span className="market-freshness" title={sourceDescription ?? `数据源最后可用K线：${marketTime(lastBarTime)}`} tabIndex={sourceDescription ? 0 : undefined} aria-label={sourceDescription}>{isStale ? '刷新失败 · ' : ''}{marketTime(inspecting || replayMode ? quote?.time : lastBarTime ?? quote?.time)}</span>
          {indicatorControls.filter(item => toolbarIndicators.has(item.key)).map((item) => <button key={item.key} aria-pressed={visibleIndicators.has(item.key)} className={visibleIndicators.has(item.key) ? 'is-active' : ''} onClick={() => toggleIndicator(item.key)}>{item.label}</button>)}
          {toolbarIndicators.has('volume') && <button aria-pressed={showVolume} className={`pane-toggle ${showVolume ? 'is-active' : ''}`} onClick={() => onShowVolume(!showVolume)} title={showVolume ? '隐藏成交量窗格' : '显示成交量窗格'}>{showVolume ? <Eye size={11} /> : <EyeOff size={11} />}VOL</button>}
          {toolbarIndicators.has('macd') && <button aria-pressed={showMacd} className={`pane-toggle ${showMacd ? 'is-active' : ''}`} onClick={() => onShowMacd(!showMacd)} title={showMacd ? '隐藏MACD窗格' : '显示MACD窗格'}>{showMacd ? <Eye size={11} /> : <EyeOff size={11} />}MACD</button>}
          {!replayMode ? <button className="replay-launch" onClick={() => startReplay()} disabled={bars.length < 50} title="从历史时点逐根回放"><RotateCcw size={11} />回放</button> : null}
          <span className={`source-pill ${isDemo ? 'demo' : isStale ? 'stale' : ''}`} title={sourceDescription}>{source ?? '等待数据'}</span>
        </div>

      </div>
      {notice}
      {missingReplay ? <div className="chart-history" role="status">
        <span>上次回放的时间不在当前行情范围内。加载对应行情后再试，或重置模拟账户。</span>
        <button type="button" onClick={() => startReplay(true)}>重置并重新回放</button>
      </div> : null}
      {replayMode ? <div className="replay-toolbar"><span className="replay-status"><i />REPLAY <b>{replayIndex + 1}</b><em>/ {bars.length}</em></span><button onClick={() => setReplayPlaying((value) => !value)} title={replayPlaying ? '暂停' : '播放'}>{replayPlaying ? <Pause size={13} fill="currentColor" /> : <Play size={13} fill="currentColor" />}</button><button onClick={stepReplay} title="下一根K线"><StepForward size={13} /></button><span className="replay-clock">{rangeTime(latest?.time ?? 0, interval)}</span><span className="replay-account"><small>模拟权益</small><strong>{formatNumber(replayEquity, 2)}</strong><em>仓位 {formatNumber(replayAccount.quantity, 4)}</em></span><button className="paper-buy" onClick={() => placeReplayOrder('buy')}>买入25%</button><button className="paper-sell" onClick={() => placeReplayOrder('sell')}>全部卖出</button><button className="replay-exit" onClick={() => { setReplayDataset(null); setReplayPlaying(false) }} title="返回实时图表"><X size={13} /></button></div> : null}
      {!replayMode && onLoadHistory && history.status !== 'idle' ? <div className="chart-history" role="status">
        <span>{history.status === 'loading' ? '正在加载更早行情…' : history.status === 'end' ? '已到该数据源的历史起点' : `更早行情暂不可用：${history.error}。向左查看可重试。`}</span>
      </div> : null}
      <div className="chart-scroll-area">
        <div className="chart-canvas-wrap" ref={canvasWrapRef} style={{ minHeight: minimumChartHeight }}>
          <div className="chart-canvas" ref={containerRef} aria-label="金融K线、成交量与MACD技术指标图" />
          {inspecting && visibleIndicators.size > 0 && (
            <div className="pane-caption indicator-readout">
              {indicatorControls.filter(item => visibleIndicators.has(item.key)).map(({ key, label }) => (
                <span key={key}><strong>{label}</strong> {indicatorKeys(key).map(indicatorValue).join(' / ')}</span>
              ))}
            </div>
          )}
          {showVolume ? <div className="pane-caption volume-caption" ref={volumeCaptionRef}><button aria-label="隐藏成交量" onClick={() => onShowVolume(false)} title="隐藏成交量"><Eye size={11} /></button><strong>VOL · 成交量</strong><span>{formatNumber(quote?.volume, 0)}</span></div> : null}
          {showMacd ? <div className="pane-caption macd-caption" ref={macdCaptionRef}><button aria-label="隐藏MACD" onClick={() => onShowMacd(false)} title="隐藏MACD"><Eye size={11} /></button><strong>MACD (12, 26, 9)</strong><span className="macd-value">M {indicatorValue('macd')}</span><span className="signal-value">S {indicatorValue('macd_signal')}</span></div> : null}
          <div className="chart-time-axis" aria-label="当前可见K线时间范围"><span ref={timeStartRef} /><span ref={timeMiddleRef} /><span ref={timeEndRef} /></div>
          <div className={`crosshair-time-label${inspecting ? ' is-visible' : ''}`} ref={crosshairTimeRef} aria-hidden={!inspecting}>
            {inspecting && rangeTime(quote.time, interval)}
          </div>
        </div>
      </div>

    </section>
  )
})
