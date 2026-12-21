import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { api } from './api'
import type { PortfolioResult } from './types'

const asset = { symbol: 'BTC-USD', name: 'BTC', asset_class: 'crypto', currency: 'USD', tags: [] }
vi.mock('./api', () => ({ api: {
  searchAssets: async () => [asset], getStrategies: async () => [], listRuns: async () => [],
  getMarket: async () => ({ asset, bars: [], source: 'auto', indicators: {} }),
  listLabStrategies: vi.fn(async () => []), runPortfolio: vi.fn(),
} }))
vi.mock('./lab-project-library', () => ({ listLabProjects: async () => [] }))
vi.mock('./components/SavedLabBacktest', () => ({ SavedLabStrategyPicker: () => null }))
vi.mock('./components/AlertDrawer', () => ({ AlertDrawer: () => null }))
vi.mock('./components/StrategyPanel', () => ({ StrategyPanel: () => null }))
vi.mock('./components/TradingChart', () => ({ TradingChart: () => <div>测试行情</div> }))
vi.mock('./components/EquityChart', () => ({ EquityChart: () => <div>组合净值图</div> }))
vi.mock('./components/BkcControls', () => ({ ChainOrderPanel: () => null }))
vi.mock('./components/QuantJudgeWorkspace', () => ({ QuantJudgeWorkspace: () => <div>市场已挂载</div> }))

beforeEach(() => {
  window.history.replaceState(null, '', '/#single')
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() })
  vi.spyOn(console, 'error')
  vi.spyOn(console, 'warn')
})
afterEach(() => {
  cleanup()
  try {
    expect(console.error).not.toHaveBeenCalled()
    expect(console.warn).not.toHaveBeenCalled()
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  }
})
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

it('defers inactive workspaces and releases the idle library and portfolio DOM', async () => {
  const { container } = render(<App />)
  await screen.findByText('测试行情')
  expect(container.querySelector('.retained-workspace')).toBeNull()
  expect(api.listLabStrategies).not.toHaveBeenCalled()
  expect(screen.queryByText('市场已挂载')).toBeNull()
  click('投资组合')
  fireEvent.change(await screen.findByLabelText('SPY 目标权重'), { target: { value: '42' } })
  click('策略实验室')
  await screen.findByText('我的策略')
  expect(container.querySelector('.portfolio-workspace')).toBeNull()
  click('投资组合')
  expect(container.querySelector('.lab-workbench')).toBeNull()
  expect(screen.getByLabelText('SPY 目标权重')).toHaveValue(42)
})

it('guards a real Python draft until the user explicitly discards it', async () => {
  render(<App />)
  click('策略实验室')
  const create = await screen.findByRole('button', { name: '新建策略' })
  await waitFor(() => expect(create).toBeEnabled())
  fireEvent.click(create)
  const code = await screen.findByLabelText('Python 策略代码')
  fireEvent.change(code, { target: { value: '# unsaved' } })
  click('投资组合')
  click('取消，保留当前内容')
  expect(window.location.hash).toBe('#research')
  expect(code).toHaveValue('# unsaved')
  click('投资组合')
  click('放弃修改')
  await screen.findByText('多资产组合构建')
  click('策略实验室')
  expect(screen.getByRole('button', { name: '新建策略' })).toBeEnabled()
  expect(screen.queryByLabelText('Python 策略代码')).toBeNull()
})

it('accepts a portfolio result while away without starting a second run', async () => {
  let finish!: (result: PortfolioResult) => void
  vi.mocked(api.runPortfolio).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  render(<App />)
  click('投资组合')
  await screen.findByLabelText('SPY 目标权重')
  click('运行回测')
  click('行情与回测')
  await act(async () => finish({
    run_id: 'completed-away', strategy: { name: '测试组合' }, metrics: { trade_count: 0 }, trades: [], equity: [], assets: [],
    warnings: ['测试提示'], data_source: 'auto',
  } as unknown as PortfolioResult))
  expect(screen.queryByText('组合净值图')).toBeNull()
  click('投资组合')
  expect(await screen.findByText('组合净值图')).toBeVisible()
  expect(screen.getByText(/当前结果：测试组合/)).toBeVisible()
  fireEvent.click(screen.getByRole('tab', { name: /可信度/ }))
  expect(screen.getByText('测试提示')).toBeVisible()
  click('行情与回测')
  expect(screen.queryByText('测试提示')).toBeNull()
  click('投资组合')
  expect(screen.getByText('测试提示')).toBeVisible()
  expect(api.runPortfolio).toHaveBeenCalledTimes(1)
})

it('keeps delayed portfolio errors inside the originating workspace', async () => {
  let fail!: (error: Error) => void
  vi.mocked(api.runPortfolio).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
  render(<App />)
  click('投资组合')
  await screen.findByLabelText('SPY 目标权重')
  click('运行回测')
  click('策略实验室')
  await act(async () => fail(new Error('组合专属错误')))
  expect(screen.queryByText('组合专属错误')).toBeNull()
  click('投资组合')
  expect(screen.getByText('组合专属错误')).toBeVisible()
})
