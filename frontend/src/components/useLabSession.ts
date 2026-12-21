import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api } from '../api'
import type { ImportedPythonProject } from '../compute/pythonProject'
import { listLabProjects, type LabProjectEntry } from '../lab-project-library'
import { labOwnerHeaders, multiJobActive, multiJobEngine } from '../lab-strategy-types'
import type { LabBacktestSettings, LabDraft, LabMultiCoverage, LabMultiDraft, LabMultiEngine, LabMultiJob, LabRunSummary, LabStrategy, LabStrategySummary } from '../lab-strategy-types'
import { labMultiApi, type LabIndustryCoverage, type LabMultiCapabilities } from '../lab-multi-api'
import { request, RUNTIME_CHANGED_EVENT } from '../request'
import type { Asset, BacktestResult, StrategyRelease } from '../types'
import { type LabInspectorView } from './RqAlphaCodeWorkspace'
import { checkComparisonEngines, comparisonLabels, type ComparisonRow, type PreparedComparison } from '../compute/compareBacktests'
import { message, nativeDraft, type SingleRunSnapshot, type HistoryBatch, snapshotSettings, settingsError } from './labSessionHelpers'

export interface LabWorkspaceProps {
  typeControl?: ReactNode
  templateEditor?: ReactNode
  ownerId: string
  assets: Asset[]
  defaults: LabBacktestSettings
  active: boolean
  onRunSaved: () => void
}

export function useLabSession({ ownerId, active, defaults, onRunSaved }: LabWorkspaceProps) {
  const [comparisons, setComparisons] = useState<ComparisonRow[]>([])
  const [retryComparison, setRetryComparison] = useState<PreparedComparison | null>(null)
  const [incomingArchive, setIncomingArchive] = useState<{ file: File } | null>(null)
  const archiveInput = useRef<HTMLInputElement>(null)
  const [openedProject, setOpenedProject] = useState<ImportedPythonProject | null>(null)
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [localLibrary, setLocalLibrary] = useState<{ ownerId: string; entries: LabProjectEntry[] } | null>(null)
  const [projectListError, setProjectListError] = useState('')
  const [items, setItems] = useState<LabStrategySummary[] | null>(null)
  const [listError, setListError] = useState('')
  const [listAttempt, setListAttempt] = useState(0)
  const [draft, setDraft] = useState<LabDraft | null>(null)
  const [record, setRecord] = useState<LabStrategy | null>(null)
  const [baseline, setBaseline] = useState('')
  const [editorKey, setEditorKey] = useState(0)
  const [opening, setOpening] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [nextAction, setNextAction] = useState<(() => void) | null>(null)
  const [running, setRunning] = useState(false)
  const [runError, setRunError] = useState('')
  const [result, setResult] = useState<BacktestResult | null>(null)
  const [inspectorView, setInspectorView] = useState<LabInspectorView>('settings')
  const [proofVisited, setProofVisited] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [history, setHistory] = useState<LabRunSummary[] | null>(null)
  const [historyError, setHistoryError] = useState('')
  const [historyAttempt, setHistoryAttempt] = useState(0)
  const [deleteCandidate, setDeleteCandidate] = useState<HistoryBatch | null>(null)
  const [deletingHistory, setDeletingHistory] = useState(false)
  const [deleteHistoryError, setDeleteHistoryError] = useState('')
  const [selectedRun, setSelectedRun] = useState<SingleRunSnapshot | null>(null)
  const [industryCheck, setIndustryCheck] = useState<{ owner: string; asOf: string | undefined; rows: LabIndustryCoverage[] | null; error: string } | null>(null)
  const [industryAttempt, setIndustryAttempt] = useState(0)
  const [job, setJob] = useState<LabMultiJob | null>(null)
  const [previousSuccess, setPreviousSuccess] = useState<LabMultiJob | null>(null)
  const [jobs, setJobs] = useState<LabMultiJob[] | null>(null)
  const [jobsError, setJobsError] = useState('')
  const [jobsAttempt, setJobsAttempt] = useState(0)
  const [pollError, setPollError] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [capabilityCheck, setCapabilityCheck] = useState<{ engine: LabMultiEngine; data: LabMultiCapabilities | null; error: string } | null>(null)
  const [capabilityAttempt, setCapabilityAttempt] = useState(0)
  const [coverageCheck, setCoverageCheck] = useState<{ settings: LabMultiDraft['settings']; data: LabMultiCoverage | null; error: string } | null>(null)
  const [coverageBusy, setCoverageBusy] = useState(false)
  const [releases, setReleases] = useState<StrategyRelease[]>([])
  const [loadingRun, setLoadingRun] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const operationRef = useRef(0)
  const resultRequest = useRef(0)
  const runRequest = useRef<AbortController | null>(null)
  const openRequestRef = useRef<AbortController | null>(null)
  const saveInFlightRef = useRef(false)
  const pendingCreateRef = useRef<{ id: string; snapshot: LabDraft } | null>(null)
  const pendingImportRef = useRef<{ id: string; signature: string } | null>(null)
  const pendingExitRef = useRef<(() => void) | null>(null)
  const multiSubmitId = useRef<{ revision: number; id: string } | null>(null)
  const coverageRequest = useRef<AbortController | null>(null)
  const jobMutation = useRef<AbortController | null>(null)
  const navigationHandledRef = useRef('')
  const currentOwner = useRef(ownerId)

  const libraryBusy = opening || archiveBusy
  const libraryEntries = useMemo(() => [
    ...(items ?? []).map(item => ({ type: 'strategy' as const, item })),
    ...(localLibrary?.ownerId === ownerId ? localLibrary.entries : []).map(item => ({ type: 'project' as const, item })),
  ].sort((left, right) => right.item.updated_at.localeCompare(left.item.updated_at)), [items, localLibrary, ownerId])
  const dirty = !!draft && JSON.stringify(draft) !== baseline
  const strategyId = record?.id
  const multi = draft?.kind === 'multi_python' ? draft : null
  const multiId = multi ? strategyId : undefined
  const isMulti = !!multi
  const multiEngine = multi?.settings.engine_id ?? 'atlas_portfolio'
  const rqalpha = isMulti && multiEngine === 'rqalpha'
  const readOnly = !!draft && !nativeDraft(draft)
  const industryAsOf = multi?.settings.start ? new Date(Date.parse(multi.settings.start) + 8 * 60 * 60 * 1000).toISOString().slice(0, 10) : undefined
  const industryCheckCurrent = industryCheck?.owner === ownerId && industryCheck.asOf === industryAsOf
  const industries = industryCheckCurrent ? industryCheck.rows : null
  const industryError = industryCheckCurrent ? industryCheck.error : ''
  const selectedIndustry = industries?.find(row => row.id === multi?.settings.industry)
  const capability = capabilityCheck?.engine === multiEngine ? capabilityCheck.data : null
  const capabilityError = capabilityCheck?.engine === multiEngine ? capabilityCheck.error : ''
  const coverage = coverageCheck?.settings === multi?.settings ? coverageCheck : null
  const inFlightJob = multiJobActive(job) ? job : jobs?.find(multiJobActive) ?? null
  const activeJobId = inFlightJob?.id
  const runningMulti = multiJobActive(inFlightJob) || running
  const industryUnavailable = multi?.settings.industry
    ? industryError || (industries === null ? '正在读取行业股票池。' : !selectedIndustry?.symbols.length ? selectedIndustry?.reason || '行业股票池尚未准备。'
      : multi.settings.symbols.some(symbol => !selectedIndustry.symbols.some(item => item.symbol === symbol && (multi.settings.interval === '1d' || item.minute_available !== false))) ? '所选股票不属于所选日期的行业名单，或尚无可用分钟行情，请核对并手动移除。' : '')
    : ''
  const minuteUnavailable = multi && multi.settings.interval !== '1d'
    ? !multi.settings.industry ? '分钟回测仅支持已准备的行业/题材股票池，请先选择股票池。'
      : !selectedIndustry?.start || !selectedIndustry.end || !capability?.minute_intervals?.includes(multi.settings.interval) || !selectedIndustry.minute_intervals.includes(multi.settings.interval)
        ? selectedIndustry?.reason || capability?.minute_reason || '尚未准备与当前行业配套的冻结分钟行情。' : ''
    : ''
  const single = draft && draft.kind !== 'multi_python' ? draft : null
  const proofSettings = single?.settings ?? defaults
  const proofQuery = proofSettings.symbol && proofSettings.asset_class ? {
    symbol: proofSettings.symbol, asset_class: proofSettings.asset_class, interval: proofSettings.interval,
    data_source: proofSettings.data_source, adjustment: proofSettings.data_source === 'huggingface' ? 'raw' as const : 'auto' as const,
  } : null
  const reportChoices = !single ? [] : comparisons.length
    ? comparisons.flatMap(row => row.result && row.result.compute?.storage_status !== 'local'
      ? [{ id: row.result.run_id, engine: comparisonLabels[row.engine] }] : [])
    : result && result.compute?.storage_status !== 'local' ? [{ id: result.run_id, engine: result.backtest_engine ? comparisonLabels[result.backtest_engine] : '历史报告' }] : []
  const singleAdjustment: 'raw' | 'auto' = single?.settings.data_source === 'huggingface' ? 'raw' : 'auto'
  const unavailable = single?.settings.symbol ? checkComparisonEngines({ ...single.settings }).filter(engine => engine.state === 'unavailable') : []
  const runDisabledReason = readOnly ? '旧版策略只读保留，请新建 RQAlpha 策略。' : !multi ? (single &&
    (single.language !== 'python' ? '当前语言支持编辑与下载，回测需要 Python。'
      : settingsError(single.settings) || (!single.settings.symbol ? '请选择回测标的。' : undefined))) || undefined
    : dirty || !record ? '请先保存当前修改，再运行回测。'
    : capability?.available === false ? capability.reason || '执行环境未就绪。'
    : !capability?.available ? capabilityError || '正在读取执行环境。'
    : settingsError(multi.settings) ? settingsError(multi.settings)
    : industryUnavailable || minuteUnavailable ? industryUnavailable || minuteUnavailable
    : multi.settings.symbols.length < 1 ? '请加入至少一只 A 股。'
    : coverage?.data?.available === false ? coverage.data.reason || '当前配置的行情覆盖不完整。'
    : undefined
  const singleResultStale = !!(draft && draft.kind !== 'multi_python' && selectedRun &&
    ((selectedRun.source !== undefined && selectedRun.source !== draft.source) ||
      snapshotSettings(selectedRun.settings) !== snapshotSettings(draft.settings)))
  const multiResultStale = !!(job && (job.revision !== record?.revision || multiJobEngine(job) !== multiEngine || dirty))

  useEffect(() => {
    const controller = new AbortController()
    api.listLabStrategies(ownerId, controller.signal).then(value => {
      if (!controller.signal.aborted) setItems(value)
    }).catch(reason => {
      if (!controller.signal.aborted) setListError(message(reason, '无法读取策略列表'))
    })
    return () => controller.abort()
  }, [listAttempt, ownerId])

  useEffect(() => {
    let cancelled = false
    listLabProjects(ownerId).then(entries => {
      if (!cancelled) {
        setProjectListError('')
        setLocalLibrary({ ownerId, entries })
      }
    }).catch(reason => {
      if (!cancelled) setProjectListError(message(reason, '无法读取 ZIP 项目列表'))
    })
    return () => { cancelled = true }
  }, [listAttempt, ownerId])

  useEffect(() => {
    if (!strategyId || isMulti || !historyOpen) return
    const controller = new AbortController()
    api.listLabRuns(ownerId, strategyId, controller.signal).then(value => {
      if (!controller.signal.aborted) setHistory(value)
    }).catch(reason => {
      if (!controller.signal.aborted) setHistoryError(message(reason, '无法读取回测历史'))
    })
    return () => controller.abort()
  }, [ownerId, strategyId, isMulti, historyOpen, historyAttempt])


  useEffect(() => {
    if (!multiId) return
    const sequence = resultRequest.current
    const controller = new AbortController()
    labMultiApi.jobs(ownerId, multiId, controller.signal).then(async rows => {
      if (controller.signal.aborted) return
      setJobs(rows)
      const latest = rows.find(multiJobActive) ?? rows[0]
      const recentSuccess = rows.find(row => row.status === 'succeeded')
      const [details, success] = await Promise.all([
        latest ? labMultiApi.job(ownerId, latest.id, controller.signal) : null,
        recentSuccess && recentSuccess.id !== latest?.id ? labMultiApi.job(ownerId, recentSuccess.id, controller.signal) : null,
      ])
      if (controller.signal.aborted) return
      if (details && sequence === resultRequest.current) setJob(current => current ?? details)
      if (success) setPreviousSuccess(current => current ?? success)
    }).catch(reason => { if (!controller.signal.aborted) setJobsError(message(reason, '无法读取回测历史')) })
    return () => controller.abort()
  }, [ownerId, multiId, jobsAttempt])

  useEffect(() => {
    if (!activeJobId || !active) return
    const controller = new AbortController()
    let timer: number | undefined
    const poll = async () => {
      try {
        const next = await labMultiApi.job(ownerId, activeJobId, controller.signal)
        if (controller.signal.aborted) return
        setPollError('')
        setJob(current => current?.id === next.id && multiJobActive(current) ? next : current)
        if (!multiJobActive(next)) {
          if (next.status === 'succeeded') setPreviousSuccess(next)
          setJobs(current => current ? [next, ...current.filter(row => row.id !== next.id)] : [next])
          return
        }
      } catch (reason) {
        if (controller.signal.aborted) return
        setPollError(message(reason, '无法读取任务状态，稍后重试'))
      }
      timer = window.setTimeout(poll, 1_500)
    }
    timer = window.setTimeout(poll, 750)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [active, activeJobId, ownerId])

  useEffect(() => {
    if (!rqalpha) return
    const controller = new AbortController()
    labMultiApi.industries(ownerId, controller.signal, industryAsOf).then(rows => {
      if (!controller.signal.aborted) setIndustryCheck({ owner: ownerId, asOf: industryAsOf, rows, error: '' })
    }).catch(reason => {
      if (!controller.signal.aborted) setIndustryCheck({ owner: ownerId, asOf: industryAsOf, rows: null, error: message(reason, '无法读取行业股票池。') })
    })
    return () => controller.abort()
  }, [rqalpha, ownerId, industryAttempt, industryAsOf, editorKey])

  useEffect(() => {
    if (!rqalpha) return
    const controller = new AbortController()
    labMultiApi.capabilities(ownerId, controller.signal, multiEngine).then(value => {
      if (!controller.signal.aborted) {
        setCapabilityCheck(value.engine_id && value.engine_id !== multiEngine
          ? { engine: multiEngine, data: null, error: '执行环境返回的引擎不匹配，请重试。' }
          : { engine: multiEngine, data: value, error: '' })
      }
    }).catch(reason => {
      if (!controller.signal.aborted) setCapabilityCheck({ engine: multiEngine, data: null, error: message(reason, '无法检查隔离执行环境') })
    })
    return () => controller.abort()
  }, [rqalpha, multiEngine, ownerId, capabilityAttempt, editorKey])

  useEffect(() => {
    if (!strategyId) return
    const controller = new AbortController()
    const load = () => {
      request<StrategyRelease[]>('/strategy-releases', { headers: labOwnerHeaders(ownerId), signal: controller.signal }).then(rows => {
        if (!controller.signal.aborted && Array.isArray(rows)) setReleases(rows.filter(row => row.owned && row.lab_strategy_id === strategyId))
      }).catch(() => undefined)
    }
    load()
    window.addEventListener(RUNTIME_CHANGED_EVENT, load)
    return () => { controller.abort(); window.removeEventListener(RUNTIME_CHANGED_EVENT, load) }
  }, [ownerId, strategyId])

  useEffect(() => () => {
    operationRef.current += 1
    resultRequest.current += 1
    openRequestRef.current?.abort()
    runRequest.current?.abort()
    coverageRequest.current?.abort()
    jobMutation.current?.abort()
    pendingExitRef.current = null
  }, [])

  const resetEditor = useCallback((next: LabDraft | null, saved: LabStrategy | null = null, initial = next) => {
    operationRef.current += 1
    resultRequest.current += 1
    openRequestRef.current?.abort()
    runRequest.current?.abort()
    runRequest.current = null
    coverageRequest.current?.abort()
    jobMutation.current?.abort()
    pendingCreateRef.current = null
    pendingImportRef.current = null
    multiSubmitId.current = null
    setEditorKey(key => key + 1)
    setOpening(false); setRunning(false); setLoadingRun(false)
    setOpenedProject(null); setIncomingArchive(null); setArchiveBusy(false)
    setDraft(next); setRecord(saved); setBaseline(initial ? JSON.stringify(initial) : '')
    setError(''); setConflict(false); setRunError(''); setResult(null); setComparisons([])
    setRetryComparison(null)
    setInspectorView('settings')
    setHistoryOpen(false); setHistory(null); setHistoryError(''); setSelectedRun(null)
    setDeleteCandidate(null); setDeletingHistory(false); setDeleteHistoryError('')
    setJob(null); setPreviousSuccess(null); setJobs(null); setJobsError(''); setPollError(''); setCancelling(false)
    setCoverageCheck(null); setCoverageBusy(false); setReleases([])
    setCapabilityCheck(null)
  }, [])

  useEffect(() => {
    if (currentOwner.current === ownerId) return
    currentOwner.current = ownerId
    resetEditor(null)
    setItems(null)
    setProjectListError('')
    setIndustryCheck(null)
  }, [ownerId, resetEditor])

  return {
    comparisons, setComparisons, retryComparison, setRetryComparison, incomingArchive,
    setIncomingArchive, archiveInput, openedProject, setOpenedProject, archiveBusy, setArchiveBusy,
    setLocalLibrary, projectListError, items, setItems, listError, setListError, setListAttempt, draft,
    setDraft, record, setRecord, setBaseline, editorKey, opening, setOpening, saving, setSaving, error,
    setError, conflict, setConflict, nextAction, setNextAction, running, setRunning, runError,
    setRunError, result, setResult, inspectorView, setInspectorView, proofVisited, setProofVisited,
    historyOpen, setHistoryOpen, history, setHistory, historyError, setHistoryError, setHistoryAttempt,
    deleteCandidate, setDeleteCandidate, deletingHistory, setDeletingHistory, deleteHistoryError,
    setDeleteHistoryError, selectedRun, setSelectedRun, setIndustryCheck, setIndustryAttempt, job,
    setJob, previousSuccess, setPreviousSuccess, jobs, setJobs, jobsError, setJobsError, setJobsAttempt,
    pollError, setPollError, cancelling, setCancelling, setCapabilityCheck, setCapabilityAttempt,
    setCoverageCheck, coverageBusy, setCoverageBusy, releases, loadingRun, setLoadingRun, fileInput,
    operationRef, resultRequest, runRequest, openRequestRef, saveInFlightRef, pendingCreateRef, pendingImportRef,
    pendingExitRef, multiSubmitId, coverageRequest, jobMutation, navigationHandledRef, currentOwner,
    libraryBusy, libraryEntries, dirty, multi, isMulti, multiEngine, rqalpha, readOnly, industries,
    industryError, capability, capabilityError, coverage, inFlightJob, runningMulti, industryUnavailable,
    minuteUnavailable, proofQuery, reportChoices, singleAdjustment, unavailable, runDisabledReason,
    singleResultStale, multiResultStale, resetEditor, active, ownerId, defaults, onRunSaved,
  }
}

export type LabSession = ReturnType<typeof useLabSession>
