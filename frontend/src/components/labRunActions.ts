import { api } from '../api'
import type { LabMultiJob } from '../lab-strategy-types'
import { labMultiApi } from '../lab-multi-api'
import { ApiError } from '../request'
import type { BacktestResult } from '../types'
import { compareBacktests, comparisonEngines, runPreparedComparison, type ComparisonRow, type PreparedComparison } from '../compute/compareBacktests'
import { message, type HistoryBatch, settingsError } from './labSessionHelpers'
import { type LabSession } from './useLabSession'
import type { useLabEditor } from './useLabEditor'

export function labRunActions(session: LabSession, editor: ReturnType<typeof useLabEditor>) {
  const {
    setComparisons, setRetryComparison, draft, record, setRunning, setRunError, result, setResult,
    setInspectorView, setHistory, setHistoryAttempt, deleteCandidate, setDeleteCandidate,
    deletingHistory, setDeletingHistory, setDeleteHistoryError, setSelectedRun, job, setJob,
    setPreviousSuccess, setJobs, setPollError, setCancelling, setCoverageCheck, coverageBusy,
    setCoverageBusy, setLoadingRun, operationRef, resultRequest, runRequest, multiSubmitId, coverageRequest,
    jobMutation, multi, readOnly, inFlightJob, runningMulti, industryUnavailable, minuteUnavailable,
    singleAdjustment, unavailable, runDisabledReason, ownerId, onRunSaved,
  } = session
  const { save } = editor

  const checkCoverage = async () => {
    if (!multi || readOnly || coverageBusy || industryUnavailable || minuteUnavailable) return
    const controller = new AbortController()
    coverageRequest.current?.abort()
    coverageRequest.current = controller
    setCoverageBusy(true); setCoverageCheck(null)
    try {
      const data = await labMultiApi.preflight(ownerId, multi.settings, controller.signal)
      if (!controller.signal.aborted) setCoverageCheck({ settings: multi.settings, data, error: '' })
    } catch (reason) {
      if (!controller.signal.aborted) setCoverageCheck({ settings: multi.settings, data: null, error: message(reason, '无法读取行情覆盖') })
    } finally {
      if (!controller.signal.aborted) setCoverageBusy(false)
      if (coverageRequest.current === controller) coverageRequest.current = null
    }
  }

  const runSingle = async (retry?: PreparedComparison) => {
    if (!draft || draft.kind === 'multi_python' || runDisabledReason || runRequest.current) return
    const snapshot = draft
    const started = operationRef.current
    const invalid = settingsError(snapshot.settings)
    if (invalid || !snapshot.settings.symbol) { setRunError(invalid || '请选择回测标的。'); return }
    const controller = new AbortController()
    runRequest.current = controller
    resultRequest.current += 1
    setRunning(true); setLoadingRun(false); setRunError(''); setComparisons([]); setResult(null)
    setSelectedRun({ settings: snapshot.settings, source: snapshot.source })
    const portable = /\bdef\s+target\s*\(/.test(snapshot.source)
    setRetryComparison(null)
    const updateRows = (rows: ComparisonRow[]) => {
      if (operationRef.current === started) setComparisons(rows)
    }
    try {
      const saved = record ?? await save()
      if (controller.signal.aborted || operationRef.current !== started) return
      if (!saved) {
        setRunError('无法保存新策略。请检查策略名称或连接后重试。')
        return
      }
      const history = { lab_strategy_id: saved.id, lab_comparison_id: crypto.randomUUID().replaceAll('-', ''), persist: true }
      const rows = retry ? await runPreparedComparison({ ...retry, request: { ...retry.request, ...history } }, controller.signal, updateRows, ownerId, unavailable)
        : await compareBacktests({
        ...snapshot.settings, strategy_name: snapshot.name,
        adjustment: singleAdjustment,
        strategy_id: portable ? 'python_portable' : 'python_bounded',
        python_source: portable ? undefined : snapshot.source,
        portable_python: portable ? snapshot.source : undefined,
        ...history, params: {},
      }, controller.signal, updateRows, ownerId, undefined, unavailable, prepared => {
        if (operationRef.current === started) setRetryComparison(prepared)
      })
      if (controller.signal.aborted) return
      const next = rows.find(row => row.result)?.result
      if (next) setResult(next)
      if (next) {
        setHistoryAttempt(value => value + 1)
        onRunSaved()
      }
    } catch (reason) {
      if (!controller.signal.aborted && operationRef.current === started) {
        setComparisons([])
        setRetryComparison(null)
        setRunError(message(reason, '回测失败'))
      }
    } finally {
      if (runRequest.current === controller) { runRequest.current = null; setRunning(false) }
    }
  }

  const runMulti = async () => {
    if (readOnly || !multi || !record || runDisabledReason || runningMulti || runRequest.current) return
    const invalid = settingsError(multi.settings)
    if (invalid) { setRunError(invalid); return }
    const controller = new AbortController()
    runRequest.current = controller
    resultRequest.current += 1
    const submission = multiSubmitId.current?.revision === record.revision
      ? multiSubmitId.current
      : { id: crypto.randomUUID(), revision: record.revision }
    multiSubmitId.current = submission
    setRunError(''); setPollError(''); setRunning(true); setLoadingRun(false)
    try {
      const data = await labMultiApi.preflight(ownerId, multi.settings, controller.signal)
      if (controller.signal.aborted) return
      setCoverageCheck({ settings: multi.settings, data, error: '' })
      if (!data.available) { setRunError(data.reason || '当前配置的行情覆盖不完整。'); return }
      const next = await labMultiApi.start(ownerId, record.id, record.revision, submission.id, controller.signal)
      if (controller.signal.aborted) return
      multiSubmitId.current = null
      if (job?.status === 'succeeded') setPreviousSuccess(job)
      if (next.status === 'succeeded') setPreviousSuccess(next)
      setJob(next)
      setJobs(current => [next, ...(current ?? []).filter(row => row.id !== next.id)])
    } catch (reason) {
      if (!controller.signal.aborted) {
        if (reason instanceof ApiError && reason.kind === 'http' && (reason.status ?? 500) < 500) multiSubmitId.current = null
        setRunError(message(reason, '无法创建回测任务，请重试'))
      }
    } finally {
      if (runRequest.current === controller) { runRequest.current = null; setRunning(false) }
    }
  }

  const cancelJob = async () => {
    if (!inFlightJob || jobMutation.current) return
    const controller = new AbortController()
    jobMutation.current = controller
    setCancelling(true); setPollError('')
    try {
      const next = await labMultiApi.cancel(ownerId, inFlightJob.id, controller.signal)
      if (!controller.signal.aborted) {
        setJob(current => current?.id === next.id ? next : current)
        setJobs(current => current?.map(row => row.id === next.id ? next : row) ?? [next])
      }
    } catch (reason) {
      if (!controller.signal.aborted) setPollError(message(reason, '无法取消回测任务'))
    } finally {
      if (jobMutation.current === controller) jobMutation.current = null
      if (!controller.signal.aborted) setCancelling(false)
    }
  }

  const openJob = async (row: LabMultiJob) => {
    const sequence = ++resultRequest.current
    setInspectorView('results')
    setLoadingRun(true); setRunError('')
    try {
      const next = await labMultiApi.job(ownerId, row.id)
      if (sequence === resultRequest.current) setJob(next)
    } catch (reason) {
      if (sequence === resultRequest.current) setRunError(message(reason, '无法打开回测快照'))
    } finally {
      if (sequence === resultRequest.current) setLoadingRun(false)
    }
  }

  const openRun = async (batch: HistoryBatch) => {
    const sequence = ++resultRequest.current
    setInspectorView('results')
    setLoadingRun(true); setRunError('')
    try {
      const loaded = await Promise.allSettled(batch.rows.map(row => api.getRun<BacktestResult>(row.id)))
      const reports = loaded.flatMap(report => report.status === 'fulfilled' ? [report.value] : [])
      if (loaded[0].status === 'rejected' && reports.length === 0) throw loaded[0].reason
      if (sequence === resultRequest.current) {
        setRetryComparison(null)
        setResult(reports.find(report => report.backtest_engine === 'atlas') ?? reports[0])
        setSelectedRun({ ...batch.first, historical: true })
        setComparisons(batch.first.comparison_id ? comparisonEngines.map(engine => {
          const report = loaded[batch.rows.findIndex(row => (row.engine ?? row.settings.backtest_engine ?? 'atlas') === engine)]
          if (report?.status === 'fulfilled') return { engine, status: 'completed', result: report.value }
          if (report?.status === 'rejected') return { engine, status: 'error', error: message(report.reason, '无法打开该引擎的报告。') }
          return { engine, status: 'skipped', error: '本次没有保存该引擎的报告。' }
        }) : [])
      }
    } catch (reason) {
      if (sequence === resultRequest.current) setRunError(message(reason, '无法打开回测结果'))
    } finally {
      if (sequence === resultRequest.current) setLoadingRun(false)
    }
  }

  const deleteHistory = async () => {
    if (!record || !deleteCandidate || deletingHistory) return
    const batch = deleteCandidate
    const started = operationRef.current
    setDeletingHistory(true); setDeleteHistoryError('')
    try {
      await api.deleteLabRun(ownerId, record.id, batch.first.id)
      if (operationRef.current !== started) return
      const ids = new Set(batch.rows.map(row => row.id))
      setHistory(current => current?.filter(row => !ids.has(row.id)) ?? current)
      if (result && ids.has(result.run_id)) {
        setResult(null); setSelectedRun(null); setComparisons([]); setRetryComparison(null)
      }
      setDeleteCandidate(null)
      setHistoryAttempt(value => value + 1)
      onRunSaved()
    } catch (reason) {
      if (operationRef.current === started) {
        setDeleteCandidate(null)
        setDeleteHistoryError(message(reason, '无法删除回测记录'))
      }
    } finally {
      if (operationRef.current === started) setDeletingHistory(false)
    }
  }

  return {
    checkCoverage, runSingle, runMulti, cancelJob, openJob, openRun, deleteHistory,
  }
}
