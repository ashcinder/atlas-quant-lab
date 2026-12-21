import { useCallback, useEffect } from 'react'
import { api } from '../api'
import { readLabProject, saveLabProject, type LabProjectEntry } from '../lab-project-library'
import { LAB_NAVIGATION, guardLabHashChange, pushAtlasHash, setLabHashGuard, trackAtlasHistoryEntry } from '../lab-navigation'
import { defaultMultiSettings } from '../lab-strategy-types'
import type { LabDraft, LabSingleDraft, LabMultiDraft, LabStrategy } from '../lab-strategy-types'
import { labMultiApi } from '../lab-multi-api'
import { ApiError } from '../request'
import { readStrategyFile } from './strategy-languages'
import { PORTABLE_PYTHON_TEMPLATE } from './CodeStrategyWorkspace'
import { message, draftOf, labRoute, nativeDraft, settingsError } from './labSessionHelpers'
import { type LabSession } from './useLabSession'

const rqalphaStarter = `from rqalpha.api import order_target_percent, update_universe


def init(context):
    context.placed = False
    update_universe(context.symbols)


def handle_bar(context, bar_dict):
    if context.placed:
        return
    weight = float(context.parameters.get("weight", 0.8 / len(context.symbols)))
    for symbol in context.symbols:
        order_target_percent(symbol, weight)
    context.placed = True
`

export function useLabEditor(session: LabSession) {
  const {
    setOpenedProject, setArchiveBusy, setLocalLibrary, setItems, draft, setDraft, record, setRecord,
    setBaseline, setOpening, setSaving, setError, setConflict, setNextAction, operationRef,
    openRequestRef, saveInFlightRef, pendingCreateRef, pendingImportRef, pendingExitRef, navigationHandledRef,
    currentOwner, dirty, readOnly, resetEditor, active, ownerId, defaults,
  } = session

  useEffect(() => {
    if (!active || !dirty) return
    const sourceIndex = trackAtlasHistoryEntry()
    const sourceHash = window.location.hash
    let restore: (() => void) | null = null
    const protect = (action: () => void) => {
      if (pendingExitRef.current) return
      pendingExitRef.current = action
      setNextAction(() => action)
    }
    const navigate = (event: Event) => {
      event.preventDefault()
      protect((event as CustomEvent<() => void>).detail)
    }
    const stopGuardingHash = setLabHashGuard(event => {
      const target = new URL(event.newURL).hash
      if (restore || new URL(event.oldURL).hash.split('?')[0] !== '#research' || target === new URL(event.oldURL).hash) return false
      const delta = trackAtlasHistoryEntry() - sourceIndex
      if (delta === 0) {
        pushAtlasHash(sourceHash)
        protect(() => { window.location.hash = target })
        return true
      }
      restore = () => { restore = null; protect(() => window.history.go(delta)) }
      window.addEventListener('hashchange', restore, { once: true })
      window.history.go(-delta)
      return true
    })
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener(LAB_NAVIGATION, navigate)
    window.addEventListener('beforeunload', unload)
    return () => {
      window.removeEventListener(LAB_NAVIGATION, navigate)
      stopGuardingHash()
      if (restore) window.removeEventListener('hashchange', restore)
      window.removeEventListener('beforeunload', unload)
    }
  }, [active, dirty, pendingExitRef, setNextAction])

  function requestExit(action: () => void) {
    if (!dirty) { action(); return }
    if (pendingExitRef.current) return
    pendingExitRef.current = action
    setNextAction(() => action)
  }

  function dismissExit() {
    pendingExitRef.current = null
    setNextAction(null)
  }

  function finishExit(action: () => void) {
    if (pendingExitRef.current !== action) return
    dismissExit()
    resetEditor(null)
    action()
  }

  const blankMulti = (source = rqalphaStarter): LabMultiDraft => ({
    kind: 'multi_python', name: '未命名策略', language: 'python', source,
    settings: { ...defaultMultiSettings, symbols: [], engine_id: 'rqalpha', interval: '1d' },
  })
  const blankSingle = (): LabSingleDraft => ({ name: '未命名策略', language: 'python', source: PORTABLE_PYTHON_TEMPLATE, settings: { ...defaults } })
  function newDraft() {
    const query = new URLSearchParams(window.location.hash.split('?')[1])
    return query.get('workbench') === 'rqalpha' ? blankMulti() : blankSingle()
  }

  async function importNew(file: File) {
    const started = ++operationRef.current
    setError(''); setOpening(true)
    try {
      const imported = await readStrategyFile(file)
      if (started !== operationRef.current) return
      const isNative = imported.language === 'python' && (
        /^\s*(?:from|import)\s+rqalpha\b/m.test(imported.source) ||
        (!/^def\s+target(?:_bps)?\s*\(/m.test(imported.source) && /^def\s+handle_bar\s*\(/m.test(imported.source))
      )
      const snapshot: LabDraft = isNative
        ? { ...blankMulti(imported.source), name: imported.name }
        : { ...blankSingle(), language: imported.language, name: imported.name, source: imported.source }
      const signature = JSON.stringify(snapshot)
      const submission = pendingImportRef.current?.signature === signature ? pendingImportRef.current
        : { id: crypto.randomUUID().replaceAll('-', ''), signature }
      pendingImportRef.current = submission
      const saved = await api.createLabStrategy(ownerId, submission.id, snapshot)
      if (started !== operationRef.current) return
      setItems(current => [saved, ...(current ?? []).filter(item => item.id !== saved.id)])
      resetEditor(draftOf(saved), saved)
    } catch (reason) {
      if (started === operationRef.current) {
        if (reason instanceof ApiError && reason.kind === 'http' && (reason.status ?? 500) < 500) pendingImportRef.current = null
        setError(message(reason, '无法导入源码'))
      }
    } finally {
      if (started === operationRef.current) setOpening(false)
    }
  }

  async function persistArchive(file: File, id?: string) {
    const saved = id ? await saveLabProject(ownerId, file, id) : await saveLabProject(ownerId, file)
    if (currentOwner.current === ownerId) {
      setLocalLibrary(current => ({
        ownerId,
        entries: [saved, ...(current?.ownerId === ownerId ? current.entries.filter(item => item.id !== saved.id) : [])],
      }))
    }
    return saved.id
  }

  async function openProject(source: File | LabProjectEntry) {
    openRequestRef.current?.abort()
    const controller = new AbortController()
    openRequestRef.current = controller
    const started = ++operationRef.current
    setArchiveBusy(true); setError('')
    try {
      const file = source instanceof File ? source : await readLabProject(ownerId, source)
      const { inspectPythonProject } = await import('../compute/pythonProject')
      const inspected = await inspectPythonProject(file, controller.signal)
      if (started !== operationRef.current || controller.signal.aborted) return
      const libraryId = source instanceof File ? await persistArchive(file) : source.id
      if (started !== operationRef.current || controller.signal.aborted) return
      resetEditor(null)
      setOpenedProject({ ...inspected, file, libraryId })
    } catch (reason) {
      if (started === operationRef.current && !controller.signal.aborted) setError(message(reason, '无法打开 ZIP 项目'))
    } finally {
      if (started === operationRef.current) setArchiveBusy(false)
    }
  }

  const open = useCallback(async (id: string, fromRelease = false) => {
    openRequestRef.current?.abort()
    const controller = new AbortController()
    openRequestRef.current = controller
    const started = ++operationRef.current
    setOpening(true); setError('')
    try {
      if (fromRelease) {
        const copied = await labMultiApi.fromRelease(ownerId, id, controller.signal)
        if (started === operationRef.current) {
          const next = draftOf(copied)
          resetEditor(next, null, nativeDraft(next) ? null : next)
        }
      } else {
        const saved = await api.getLabStrategy(ownerId, id, controller.signal)
        if (started === operationRef.current) resetEditor(draftOf(saved), saved)
      }
    } catch (reason) {
      if (started === operationRef.current) setError(message(reason, '无法打开策略'))
    } finally {
      if (started === operationRef.current) setOpening(false)
    }
  }, [ownerId, resetEditor, openRequestRef, operationRef, setError, setOpening])

  useEffect(() => {
    if (!active) return
    const read = () => {
      const hash = window.location.hash
      if (labRoute() !== '#research' || !hash.includes('?')) { navigationHandledRef.current = ''; return }
      if (navigationHandledRef.current === hash) return
      const query = new URLSearchParams(hash.split('?')[1])
      const strategy = query.get('strategy')
      const copy = query.get('copy')
      if (!strategy && !copy) return
      navigationHandledRef.current = hash
      void open(strategy ?? copy!, !strategy)
    }
    const timer = window.setTimeout(read, 0)
    const onHash = (event: HashChangeEvent) => { if (!guardLabHashChange(event)) read() }
    window.addEventListener('hashchange', onHash)
    return () => { window.clearTimeout(timer); window.removeEventListener('hashchange', onHash) }
  }, [active, open, navigationHandledRef])

  const save = async (): Promise<LabStrategy | null> => {
    if (!draft || readOnly || saveInFlightRef.current) return null
    const invalid = !draft.name.trim() ? '请输入策略名称。' : settingsError(draft.settings)
    if (invalid) { setError(invalid); return null }
    const snapshot = draft
    const create = record ? null : pendingCreateRef.current ?? { id: crypto.randomUUID().replaceAll('-', ''), snapshot }
    pendingCreateRef.current = create
    const started = operationRef.current
    saveInFlightRef.current = true
    setSaving(true); setError(''); setConflict(false)
    try {
      const saved = create ? await api.createLabStrategy(ownerId, create.id, create.snapshot)
        : await api.updateLabStrategy(ownerId, record!.id, record!.revision, snapshot)
      if (started !== operationRef.current) return null
      pendingCreateRef.current = null
      const submitted = create?.snapshot ?? snapshot
      setRecord(saved)
      setBaseline(JSON.stringify(draftOf(saved)))
      setDraft(current => current === submitted ? draftOf(saved) : current)
      setItems(current => [saved, ...(current ?? []).filter(item => item.id !== saved.id)])
      if (submitted !== snapshot) {
        setError('已恢复上次保存。请再保存一次，提交后续修改。')
        return null
      }
      return saved
    } catch (reason) {
      if (started === operationRef.current) {
        if (reason instanceof ApiError && reason.kind === 'http' && (reason.status ?? 500) < 500) pendingCreateRef.current = null
        setConflict(reason instanceof ApiError && reason.status === 409)
        setError(message(reason, '策略保存失败'))
      }
      return null
    } finally {
      saveInFlightRef.current = false
      setSaving(false)
    }
  }

  const backToLibrary = () => requestExit(() => {
    if (labRoute() === '#research' && window.location.hash !== '#research') window.history.replaceState(window.history.state, '', '#research')
    resetEditor(null)
  })

  return {
    requestExit, dismissExit, finishExit, newDraft, importNew, persistArchive, openProject, open,
    save, backToLibrary,
  }
}
