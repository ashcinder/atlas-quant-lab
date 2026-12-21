import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bar } from '../types'
import { TradingChart } from './TradingChart'

const mock = vi.hoisted(() => ({ overview: vi.fn(), getWindow: vi.fn(), range: { from: 0, to: 1 }, logical: undefined as undefined | (() => void), setRange: vi.fn(), fit: vi.fn() }))
vi.mock('../api', () => ({ api: { getChartOverview: mock.overview, getChartWindow: mock.getWindow } }))
vi.mock('lightweight-charts', () => ({
  CandlestickSeries: {}, LineSeries: {}, HistogramSeries: {}, ColorType: { Solid: 'solid' }, TickMarkType: {},
  createSeriesMarkers: () => ({ setMarkers: vi.fn() }),
  createChart: () => ({
    addSeries: () => ({ setData: vi.fn(), applyOptions: vi.fn(), createPriceLine: vi.fn() }),
    applyOptions: vi.fn(), panes: () => [], remove: vi.fn(), subscribeCrosshairMove: vi.fn(), unsubscribeCrosshairMove: vi.fn(),
    timeScale: () => ({
      getVisibleLogicalRange: () => mock.range, setVisibleLogicalRange: mock.setRange, fitContent: mock.fit,
      getVisibleRange: () => null, subscribeVisibleTimeRangeChange: vi.fn(), unsubscribeVisibleTimeRangeChange: vi.fn(),
      subscribeVisibleLogicalRangeChange: (fn: () => void) => { mock.logical = fn }, unsubscribeVisibleLogicalRangeChange: vi.fn(),
    }),
  }),
}))
const bar = (time: number): Bar => ({ time, open: 10, high: 11, low: 9, close: 10, volume: 1 })
const base = { bars: [bar(3), bar(4)], indicators: {}, trades: [], chartType: 'candles' as const, interval: '15m' as const, datasetKey: 'btc', showVolume: false, showMacd: false, onShowVolume: vi.fn(), onShowMacd: vi.fn(), showRangeNavigator: true, onShowRangeNavigator: vi.fn() }
beforeEach(() => {
  mock.range = { from: 0, to: 1 }
  mock.fit.mockClear(); mock.setRange.mockClear()
  mock.overview.mockReset().mockResolvedValue([])
  mock.getWindow.mockReset()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { fn(0); return 0 })
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('localStorage', { getItem: vi.fn(() => null), setItem: vi.fn(), clear: vi.fn() })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const chart = () => screen.getByLabelText('金融K线、成交量与MACD技术指标图')

function dragEarlier() {
  fireEvent.pointerDown(chart(), { clientX: 30, clientY: 30, button: 0 })
  fireEvent.pointerUp(chart(), { clientX: 120, clientY: 30, button: 0 })
}

it('loads on a drag at the left edge and preserves the visible bars when history is prepended', async () => {
  const fetch = vi.fn().mockResolvedValue([bar(1), bar(2)])
  render(<TradingChart {...base} onLoadHistory={fetch} />)
  act(() => { mock.logical?.() })
  fireEvent.pointerDown(chart(), { clientX: 30, clientY: 30, button: 0 })
  fireEvent.pointerUp(chart(), { clientX: 30, clientY: 30, button: 0 })
  expect(fetch).not.toHaveBeenCalled()
  dragEarlier()
  await waitFor(() => expect(mock.setRange).toHaveBeenCalledWith({ from: 2, to: 3 }))
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(mock.fit).toHaveBeenCalledTimes(1)
})

it('retries on the next drag after a failed request without exposing a manual history button', async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new Error('历史窗口不可用')).mockResolvedValueOnce([])
  render(<TradingChart {...base} onLoadHistory={fetch} />)
  expect(screen.queryByRole('button', { name: '加载更早行情' })).toBeNull()
  dragEarlier()
  await screen.findByText(/更早行情暂不可用：历史窗口不可用/)
  dragEarlier()
  await screen.findByText('已到该数据源的历史起点')
  expect(mock.fit).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('omits the removed range navigator', () => {
  render(<TradingChart {...base} />)
  expect(screen.queryByRole('button', { name: '区间导航' })).toBeNull()
  expect(screen.queryByRole('slider')).toBeNull()
})

const candles = Array.from({ length: 100 }, (_, i) => bar(1700000000 + i * 900))
function savedReplay(replayTime?: number) {
  const session = { replayIndex: 52, replayTime, replayAccount: { cash: 90000, quantity: 1000, trades: [] } }
  vi.mocked(localStorage.getItem).mockImplementation(key => key.includes('atlas:replay:') ? JSON.stringify(session) : null)
}

it('upgrades index-only replay sessions and does not copy them to another dataset', () => {
  savedReplay()
  const { rerender } = render(<TradingChart {...base} bars={candles} />)
  fireEvent.click(screen.getByRole('button', { name: '回放' }))
  expect(screen.getByText('53')).toBeTruthy()
  expect(localStorage.setItem).toHaveBeenCalledWith(expect.stringContaining('atlas:replay:v1:btc'), expect.stringContaining('"replayTime":' + candles[52].time))
  rerender(<TradingChart {...base} bars={candles} datasetKey="eth" />)
  expect(localStorage.setItem).not.toHaveBeenCalledWith(expect.stringContaining('atlas:replay:v1:eth'), expect.anything())
})

it('keeps a replay outside the data window intact until the user chooses to reset it', () => {
  savedReplay(candles[0].time - 900)
  render(<TradingChart {...base} bars={candles} />)
  fireEvent.click(screen.getByRole('button', { name: '回放' }))
  expect(localStorage.setItem).not.toHaveBeenCalledWith(expect.stringContaining('atlas:replay:'), expect.anything())
  fireEvent.click(screen.getByRole('button', { name: '重置并重新回放' }))
  expect(screen.getByText('71')).toBeTruthy()
  expect(localStorage.setItem).toHaveBeenCalledWith(expect.stringContaining('atlas:replay:'), expect.stringContaining('"quantity":0'))
})

it('uses the middle visible candle instead of a weekend between sessions', () => {
  const seconds = (day: number) => new Date(2026, 7, day, 10, 15).getTime() / 1000
  const bars = [6, 7, 10, 11, 12].map(day => bar(seconds(day)))
  mock.range = { from: 0, to: 4 }
  render(<TradingChart {...base} bars={bars} />)
  const axis = screen.getByLabelText('当前可见K线时间范围')
  expect(axis.children[1].textContent).toBe('2026/08/10 10:15')
})
