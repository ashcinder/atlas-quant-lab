import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bar } from '../types'
import { TradingChart } from './TradingChart'

const mock = vi.hoisted(() => ({ crosshair: vi.fn(), overview: vi.fn(), getWindow: vi.fn(), range: { from: 0, to: 1 }, logical: undefined as undefined | (() => void), setRange: vi.fn(), fit: vi.fn() }))
vi.mock('../api', () => ({ api: { getChartOverview: mock.overview, getChartWindow: mock.getWindow } }))
vi.mock('lightweight-charts', () => ({
  CandlestickSeries: {}, LineSeries: {}, HistogramSeries: {}, ColorType: { Solid: 'solid' }, TickMarkType: {},
  createSeriesMarkers: () => ({ setMarkers: vi.fn() }),
  createChart: () => ({
    addSeries: () => ({ setData: vi.fn(), applyOptions: vi.fn(), createPriceLine: vi.fn() }),
    applyOptions: vi.fn(), panes: () => [], remove: vi.fn(), subscribeCrosshairMove: mock.crosshair, unsubscribeCrosshairMove: vi.fn(),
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
  mock.crosshair.mockClear()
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

const risingCandles = candles.map(({ time }, i) => ({
  time, open: 99 + i, high: 102 + i, low: 98 + i, close: 100 + i, volume: 1000 + i,
}))

function hover(time?: number) {
  act(() => mock.crosshair.mock.calls.at(-1)![0](time == null ? {} : { time, point: { x: 70, y: 50 } }))
}

it('follows the candle time across sessions and restores the latest quote off the plot', () => {
  const friday = new Date(2026, 7, 7, 15).getTime() / 1000
  const monday = new Date(2026, 7, 10, 9, 45).getTime() / 1000
  const bars = [bar(friday), { time: monday, open: 8, high: 12, low: 7, close: 9, volume: 4321 }, bar(monday + 900)]
  const { container } = render(<TradingChart {...base} bars={bars} lastBarTime={bars[2].time} showVolume />)
  const quote = container.querySelector('.ohlc-row')!
  const time = container.querySelector('.market-freshness')!
  const latest = quote.textContent
  hover(monday)
  expect(quote.textContent).toBe('开 8高 12低 7收 9-10.00%')
  expect(quote.querySelector('b.negative')).toBeTruthy()
  expect(time.textContent).toBe('2026/08/10 09:45')
  expect(container.querySelector('.volume-caption')?.textContent).toContain('4,321')
  hover(friday)
  expect(quote.textContent).toBe('开 10高 11低 9收 10—')
  hover(friday + 900)
  expect(quote.textContent).toBe(latest)
  hover(monday)
  hover()
  expect(quote.textContent).toBe(latest)
  expect(time.textContent).toBe('2026/08/10 10:00')
  expect(mock.crosshair).toHaveBeenCalledTimes(1)
  expect(mock.fit).toHaveBeenCalledTimes(1)
})

it('keeps the hovered timestamp when earlier history arrives and prices refresh', async () => {
  const fetch = vi.fn().mockResolvedValue([{ ...bar(2), close: 8 }])
  const { container, rerender } = render(<TradingChart {...base} onLoadHistory={fetch} />)
  const quote = container.querySelector('.ohlc-row')!
  hover(3)
  expect(quote.textContent).toContain('收 10—')
  dragEarlier()
  await waitFor(() => expect(quote.textContent).toContain('收 10+25.00%'))
  rerender(<TradingChart {...base} bars={[{ ...bar(3), close: 9 }, bar(4)]} onLoadHistory={fetch} />)
  expect(quote.textContent).toContain('收 9+12.50%')
  expect(mock.fit).toHaveBeenCalledTimes(1)
})

it('uses matching indicator samples on the line chart and never borrows later values during warmup', () => {
  const bars = risingCandles
  const { container, rerender } = render(<TradingChart {...base} bars={bars} showMacd chartType="line" />)
  const macd = container.querySelector('.macd-caption')!
  hover(bars[5].time)
  expect(macd.textContent).toContain('M —S —')
  hover(bars[25].time)
  expect(macd.textContent).toContain('M 5.26S —')
  hover(bars[50].time)
  expect(container.querySelector('.indicator-readout')?.textContent).toContain('MA20 140.5')
  expect(macd.textContent).toContain('M 6.73S 6.6')
  rerender(<TradingChart {...base} bars={bars} showMacd chartType="line" datasetKey="other" />)
  expect(container.querySelector('.ohlc-row')?.textContent).toContain('收 199')
  expect(container.querySelector('.crosshair-time-label.is-visible')).toBeNull()
})

it('keeps replay time and execution anchored to the replay cursor while inspecting older candles', () => {
  const bars = risingCandles
  const { container } = render(<TradingChart {...base} bars={bars} lastBarTime={bars[99].time} />)
  fireEvent.click(screen.getByRole('button', { name: '回放' }))
  const clock = container.querySelector('.replay-clock')!.textContent
  hover(bars[20].time)
  expect(container.querySelector('.ohlc-row')?.textContent).toContain('收 120')
  fireEvent.click(screen.getByRole('button', { name: '买入25%' }))
  const entry = vi.mocked(localStorage.setItem).mock.calls.filter(([key]) => key.includes('atlas:replay:')).at(-1)!
  expect(JSON.parse(entry[1]).replayAccount.trades[0]).toMatchObject({ time: bars[70].time, price: 170 * 1.0005 })
  expect(container.querySelector('.replay-clock')!.textContent).toBe(clock)
  hover()
  expect(container.querySelector('.market-freshness')!.textContent).toBe(clock)
})
