import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { request } from '../request'
import { CloudProofControl } from './CloudProofControl'

vi.mock('../request', () => ({ request: vi.fn() }))
vi.mock('../supervisorWallet', () => ({ walletAddress: vi.fn() }))
vi.mock('./PayOrderButton', () => ({ PayOrderButton: () => null }))

const configPath = '/cloud-proofs/config'
const jobs = vi.fn<() => Promise<unknown[]>>()
const configs = () => vi.mocked(request).mock.calls.filter(([path]) => path === configPath)
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
let now = 0
let visibility = 'visible'

beforeEach(() => {
  vi.useFakeTimers()
  now += 1_000_000
  vi.setSystemTime(now)
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility as DocumentVisibilityState)
  jobs.mockReset().mockResolvedValue([])
  vi.mocked(request).mockReset().mockImplementation(async path => path === configPath ? { configured: true } : jobs())
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function show(state: 'hidden' | 'visible') {
  visibility = state
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
}

it('shares one pending and cached config across releases, with no idle polling', async () => {
  render(<>{Array.from({ length: 20 }, (_, i) => <CloudProofControl key={i} releaseId={String(i)} />)}</>)
  await advance(0)
  render(<CloudProofControl releaseId="later" />)
  await advance(30_000)
  expect(configs()).toHaveLength(1)
  expect(jobs).toHaveBeenCalledTimes(21)
  await advance(31_000)
  render(<CloudProofControl releaseId="expired" />)
  await advance(0)
  expect(configs()).toHaveLength(2)
})

it.each(['verified', 'failed', 'awaiting_payment'])('does not poll %s jobs', async status => {
  jobs.mockResolvedValue([{ status }])
  render(<CloudProofControl releaseId="a" />)
  await advance(0)
  await advance(30_000)
  show('hidden')
  show('visible')
  expect(jobs).toHaveBeenCalledTimes(1)
})

it('pauses queued jobs when hidden, resumes immediately and stops after verification', async () => {
  jobs.mockResolvedValueOnce([{ status: 'queued' }]).mockResolvedValueOnce([{ status: 'proving' }])
    .mockResolvedValue([{ status: 'verified' }])
  render(<CloudProofControl releaseId="a" />)
  await advance(0)
  show('hidden')
  await advance(30_000)
  expect(jobs).toHaveBeenCalledTimes(1)
  show('visible')
  await advance(0)
  expect(screen.getByText('Proof 生成中')).toBeTruthy()
  await advance(5000)
  expect(screen.getByText('ZKP 已验证')).toBeTruthy()
  await advance(30_000)
  expect(jobs).toHaveBeenCalledTimes(3)
})

it('never overlaps a pending poll and drops late responses after release changes', async () => {
  let resolve!: (value: unknown[]) => void
  jobs.mockResolvedValueOnce([{ status: 'running' }])
    .mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const view = render(<CloudProofControl releaseId="a" />)
  await advance(0)
  await advance(5000)
  show('hidden')
  show('visible')
  await advance(20_000)
  expect(jobs).toHaveBeenCalledTimes(2)
  view.rerender(<CloudProofControl releaseId="b" />)
  await advance(0)
  await act(async () => resolve([{ status: 'verified' }]))
  expect(screen.queryByText('ZKP 已验证')).toBeNull()
  expect(jobs).toHaveBeenCalledTimes(3)
})

it('keeps polling unchanged active jobs and retries a transient error', async () => {
  const active = [{ status: 'queued' }]
  jobs.mockResolvedValueOnce(active).mockResolvedValueOnce(active)
    .mockRejectedValueOnce(new Error('temporary')).mockResolvedValue([{ status: 'verified' }])
  render(<CloudProofControl releaseId="a" />)
  await advance(0)
  await advance(15_000)
  expect(jobs).toHaveBeenCalledTimes(4)
  expect(screen.getByText('ZKP 已验证')).toBeTruthy()
})
