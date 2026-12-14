import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { request } from '../../request'
import TradingAssetsPanel from './trading-assets-panel'

vi.mock('../../request', async (importOriginal) => ({ ...await importOriginal<object>(), request: vi.fn() }))
beforeEach(() => {
  vi.mocked(request).mockReset()
  vi.spyOn(console, 'error')
  window.history.replaceState(null, '', '#/journal/trading?run=run-1')
  vi.mocked(request).mockResolvedValue({
    accounts: [], totals: { USD: { equity: '10100', cash: '4000', profit: '100' } }, limit: 50, offset: 0,
    runs: [{ id: 'run-1', release_id: 'release-1', strategy_name: '趋势规则', strategy_version: 2, symbol: 'AAPL', market: 'US', environment: 'platform_sim', return_rate: '0.01' }],
    fills: [{ id: 'fill-1', run_id: 'run-1', signal_id: 'sig-1', side: 'buy', quantity: '10', price: '150', fee: '1.5', fee_currency: 'USD', realized_pnl: '0', pnl_currency: 'USD', environment: 'platform_sim', executed_at: '2026-01-02T00:00:00Z', symbol: 'AAPL', market: 'US', strategy_name: '趋势规则', strategy_version: 2 }],
  } as never)
})
afterEach(() => {
  cleanup()
  const warnings = vi.mocked(console.error).mock.calls.filter(args => /unique.*key|same key/i.test(args.join(' ')))
  vi.restoreAllMocks()
  expect(warnings).toEqual([])
})

it('shows linked strategy fills without writing to the manual ledger', async () => {
  render(<TradingAssetsPanel />)
  expect(await screen.findByText('10,100')).toBeTruthy()
  expect(screen.getByText('10 × 150')).toBeTruthy()
  expect(request).toHaveBeenCalledWith(expect.stringContaining('run_id=run-1'), { signal: expect.any(AbortSignal) })
})

it('links an unassigned manual fill to its order and leaves unknown profit blank', async () => {
  vi.mocked(request).mockResolvedValue({
    accounts: [], runs: [], totals: {}, limit: 50, offset: 0,
    fills: [{ id: 'manual-fill', run_id: null, order_id: 'order-1', account_id: 'account-1',
      side: 'sell', quantity: '1', price: '100', fee: '0.1', fee_currency: 'USDT',
      realized_pnl: null, pnl_currency: 'USDT', symbol: 'BTC-USDT', market: 'CRYPTO',
      executed_at: '2026-01-02T00:00:00Z' }],
  } as never)
  render(<TradingAssetsPanel />)
  expect(await screen.findByText('成本待补全')).toBeTruthy()
  expect(screen.getByRole('link', { name: '人工订单' }).getAttribute('href'))
    .toBe('#/trading?account=account-1&order=order-1')
})

it('ignores a stale response after switching filters even if the transport ignores abort', async () => {
  let finish!: (value: unknown) => void
  vi.mocked(request).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  render(<TradingAssetsPanel />)
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  const signal = vi.mocked(request).mock.calls[0][1]?.signal
  fireEvent.change(screen.getByLabelText('市场'), { target: { value: 'US' } })
  expect(await screen.findByText('10,100')).toBeTruthy()
  expect(signal?.aborted).toBe(true)
  await act(async () => finish({ accounts: [], runs: [], fills: [], totals: {} }))
  expect(screen.getByText('10,100')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('keeps runs without a release visible and lists only distinct selectable releases', async () => {
  const run = { strategy_name: '示例', strategy_version: 1, symbol: 'AAA', market: 'US', return_rate: '0' }
  vi.mocked(request).mockResolvedValueOnce({
    accounts: [], totals: {}, fills: [], runs: [
      { ...run, id: 'a' }, { ...run, id: 'b', release_id: 'v1' }, { ...run, id: 'c', release_id: 'v1' },
    ],
  })
  const { unmount } = render(<TradingAssetsPanel />)
  expect(await screen.findAllByText('示例 · AAA')).toHaveLength(3)
  expect(screen.getAllByRole('option', { name: '示例 v1' })).toHaveLength(1)
  const signal = vi.mocked(request).mock.calls[0][1]?.signal
  unmount()
  expect(signal?.aborted).toBe(true)
})
