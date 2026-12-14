import { highlightStrategyCode } from './highlightStrategyCode'
import { useDeferredValue, useEffect, useEffectEvent, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { preferredEntry } from '../project-entry'
import type { ImportedPythonProject, ProjectFilePreview, ProjectReport } from '../compute/pythonProject'
import { api } from '../api'
import { MarketUnavailableError } from '../compute/market'
import { checkComparisonEngines, comparisonEngines, comparisonError, prepareComparison, runPreparedComparison, type ComparisonEngineCheck, type ComparisonMethod, type ComparisonRow, type PreparedComparison } from '../compute/compareBacktests'
import type { LabBacktestSettings } from '../lab-strategy-types'
import type { Asset } from '../types'

const scriptComparisonReason = '此入口使用项目自己的账户和撮合。三框架回测需要入口提供 target(context)，为所选标的返回 0 到 1 的目标仓位。'

export type TreeNode = { name: string; path: string; children?: Map<string, TreeNode>; hasCode?: boolean }

function buildTree(paths: string[], root: string) {
  const tree = new Map<string, TreeNode>()
  for (const path of paths) {
    const parts = path.slice(root ? root.length + 1 : 0).split('/')
    let branch = tree
    for (const [index, name] of parts.entries()) {
      const folder = index < parts.length - 1
      const node: TreeNode = branch.get(name) ?? { name, path: folder ? parts.slice(0, index + 1).join('/') : path, children: folder ? new Map() : undefined }
      branch.set(name, node)
      if (node.children) {
        node.hasCode ||= path.endsWith('.py')
        branch = node.children
      }
    }
  }
  return tree
}

function canPreviewProjectFile(path: string) {
  return /(?:\.(?:md|markdown|json|jsonl|csv|tsv|txt|ya?ml|toml|ini|cfg|log|rst|xml|html|sql|sh)|(?:^|\/)(?:README|LICENSE|Dockerfile))$/i.test(path)
}

export function downloadFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function isStrategyEntry(path: string, prefix: string) {
  return path === prefix + 'main.py' || path === prefix + 'backtest.py' || /(?:^|\/)strategy_[^/]+\.py$/.test(path)
}

export interface PythonProjectProps {
  comparisonContext?: { settings: LabBacktestSettings; assets: Asset[]; ownerId: string }
  compact?: boolean
  children: ReactNode
  draftToolbar: ReactNode
  draftConfiguration?: ReactNode
  typeControl?: ReactNode
  draftFilename?: string
  draftDirty: boolean
  incomingArchive: { file: File } | null
  importDisabled: boolean
  onOpenArchive: () => void
  onBackToLibrary?: () => void
  initialProject?: ImportedPythonProject
  onArchiveImported?: (file: File, id?: string) => Promise<string>
}

export function usePythonProject(props: PythonProjectProps) {
  const {
    compact = false, comparisonContext, children, draftToolbar, draftConfiguration, typeControl, draftFilename,
    draftDirty, incomingArchive, importDisabled, onOpenArchive, onBackToLibrary, initialProject,
    onArchiveImported,
  } = props
  const explorerId = useId()
  const operation = useRef<AbortController | null>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const gutter = useRef<HTMLPreElement>(null)
  const highlight = useRef<HTMLPreElement>(null)
  const activeTab = useRef<HTMLDivElement>(null)
  const outputScroll = useRef<HTMLDivElement>(null)
  const outputPane = useRef<HTMLElement>(null)
  const [comparisonRows, setComparisonRows] = useState<ComparisonRow[]>([])
  const [comparisonSettings, setComparisonSettings] = useState(comparisonContext?.settings)
  const [comparisonMethod, setComparisonMethod] = useState<ComparisonMethod>('unified')
  const [inspection, setInspection] = useState<{
    file: File; entry: string; edits: Record<string, string>; settings: LabBacktestSettings
    method: ComparisonMethod; owner: string; prepared: PreparedComparison; engines: ComparisonEngineCheck[]
  } | null>(null)
  const [resultContext, setResultContext] = useState<Omit<PreparedComparison, 'request'>>()
  const [project, setProject] = useState<ImportedPythonProject | null>(initialProject ?? null)
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [newFiles, setNewFiles] = useState<string[]>([])
  const [entry, setEntry] = useState(() => initialProject ? preferredEntry(initialProject.scripts, initialProject.root) : '')
  const [active, setActive] = useState(entry)
  const [fileQuery, setFileQuery] = useState('')
  const deferredQuery = useDeferredValue(fileQuery.trim().toLowerCase())
  const [previews, setPreviews] = useState<Record<string, ProjectFilePreview>>({})
  const [previewError, setPreviewError] = useState<{ path: string; message: string } | null>(null)
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const [outputOpen, setOutputOpen] = useState(!!initialProject)
  const [outputExpanded, setOutputExpanded] = useState(false)
  const [view, setView] = useState<'draft' | 'project'>(initialProject ? 'project' : 'draft')
  const [archiveError, setArchiveError] = useState('')
  const [tabs, setTabs] = useState<string[]>(() => entry ? [entry] : [])
  const [phase, setPhase] = useState<'import' | 'check' | 'run' | 'export' | 'save' | null>(null)
  const [report, setReport] = useState<ProjectReport | null>(null)
  const [runPath, setRunPath] = useState('')
  const [runKind, setRunKind] = useState<'script' | 'comparison'>('script')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [explorerOpen, setExplorerOpen] = useState(true)
  const [newFile, setNewFile] = useState(false)
  const [newPath, setNewPath] = useState('')
  const [newFileError, setNewFileError] = useState('')
  const [outputTab, setOutputTab] = useState<'summary' | 'settings' | 'assistant'>('summary')
  const [assistantReplacement, setAssistantReplacement] = useState<{ file: string; source: string } | null>(null)
  const [assistantUndo, setAssistantUndo] = useState<{ file: string; source: string } | null>(null)
  const editorLocked = phase === 'save' || phase === 'import'
  const dirty = Object.keys(edits).length > 0
  const paths = useMemo(() => [...(project?.files.map(file => file.path) ?? []), ...newFiles], [project, newFiles])
  const tree = useMemo(() => buildTree(paths, project?.root ?? ''), [paths, project?.root])
  const scripts = useMemo(() => [...(project?.scripts ?? []), ...newFiles.filter(path => !path.endsWith('/__init__.py') && path !== '__init__.py')], [project, newFiles])
  const prefix = project?.root ? project.root + '/' : ''
  const source = Object.hasOwn(edits, active) ? edits[active] : project?.sources[active]
  const archive = project?.file
  const preview = Object.hasOwn(previews, active) ? previews[active] : undefined
  const canPreview = !!active && canPreviewProjectFile(active)
  const entryGroups = useMemo(() => {
    const preferred: string[] = []
    const other: string[] = []
    for (const path of scripts) {
      if (isStrategyEntry(path, prefix)) preferred.push(path)
      else other.push(path)
    }
    return [{ label: '常用入口', paths: preferred }, { label: '其他 Python 文件', paths: other }]
  }, [scripts, prefix])
  const entrySource = edits[entry] ?? project?.sources[entry]
  const scriptOnly = entrySource !== undefined && !/\btarget\b/.test(entrySource)
    && /^\s*if\s+__name__\s*==\s*['"]__main__['"]\s*:/m.test(entrySource)
    && !/^\s*from\s+[.\w]+\s+import\s+\*/m.test(entrySource)
    && !/\b(?:exec|globals|locals|vars)\s*\(/.test(entrySource)
  const effectiveMethod = comparisonSettings?.data_source === 'huggingface' ? comparisonMethod : 'native'
  const checked = inspection && inspection.file === archive && inspection.entry === entry && inspection.edits === edits
    && inspection.settings === comparisonSettings && inspection.method === effectiveMethod && inspection.owner === comparisonContext?.ownerId ? inspection : null
  const matchedPaths = useMemo(() => deferredQuery ? paths.filter(path => path.slice(prefix.length).toLowerCase().includes(deferredQuery)) : [], [deferredQuery, paths, prefix])
  const runLabel = runKind === 'script' ? '脚本运行' : '引擎对比'
  const activeName = active.split('/').at(-1)
  const relativePath = active.slice(prefix.length)
  const parentPath = relativePath.split('/').slice(0, -1).join(' / ')
  const highlighted = useMemo(() => source === undefined ? null : highlightStrategyCode(source, 'python'), [source])
  const lineNumbers = useMemo(() => source?.split('\n').map((_, index) => index + 1).join('\n'), [source])

  useEffect(() => () => operation.current?.abort(), [])
  useEffect(() => {
    activeTab.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [active, view])
  useEffect(() => {
    if (outputScroll.current) outputScroll.current.scrollTop = 0
  }, [outputTab, runPath])
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  useEffect(() => {
    if (!archive || !canPreview || preview || view !== 'project') return
    const controller = new AbortController()
    const signal = controller.signal
    void import('../compute/pythonProject').then(({ previewPythonProjectFile }) =>
      previewPythonProjectFile(archive, active, signal),
    ).then(result => {
      if (!signal.aborted) setPreviews(current => Object.fromEntries([...Object.entries(current).slice(-11), [active, result]]))
    }).catch(reason => {
      if (!signal.aborted) setPreviewError({ path: active, message: reason instanceof Error ? reason.message : '文件读取失败' })
    })
    return () => controller.abort()
  }, [archive, active, canPreview, preview, previewAttempt, view])

  const handledArchive = useRef<typeof incomingArchive>(null)
  const [replaceFile, setReplaceFile] = useState<File | null>(null)
  const [leavingProject, setLeavingProject] = useState(false)

  function revealOutput(tab: typeof outputTab) {
    setOutputOpen(true)
    setOutputTab(tab)
    if (tab === 'assistant') setOutputExpanded(false)
    requestAnimationFrame(() => {
      const pane = outputPane.current
      if (pane && pane.getBoundingClientRect().top > window.innerHeight * 0.65) {
        pane.scrollIntoView?.({ block: 'nearest' })
      }
    })
  }

  function openFile(path: string) {
    setView('project')
    setPreviewError(null)
    setActive(path)
    setTabs(current => current.includes(path) ? current : [...current, path])
    if (editor.current) editor.current.scrollTop = editor.current.scrollLeft = 0
    if (gutter.current) gutter.current.scrollTop = 0
    if (highlight.current) highlight.current.scrollTop = highlight.current.scrollLeft = 0
  }

  function closeTab(path: string) {
    const next = tabs.filter(tab => tab !== path)
    setTabs(next)
    if (active === path) {
      const selected = next[Math.min(tabs.indexOf(path), next.length - 1)]
      if (selected) openFile(selected)
      else setActive('')
    }
  }

  async function perform(next: 'import' | 'check' | 'run' | 'export' | 'save', action: (signal: AbortSignal) => Promise<void>) {
    if (operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setPhase(next)
    setError('')
    setMessage('')
    if (next === 'import') setArchiveError('')
    try {
      await action(controller.signal)
    } catch (reason) {
      const cancelled = reason instanceof Error && reason.name === 'AbortError'
      const detail = cancelled ? '已停止' : comparisonError(reason, '项目操作失败')
      if (next === 'import') setArchiveError(detail)
      else if (cancelled) setMessage(detail)
      else { setError(detail); if (next === 'save') revealOutput('summary') }
    } finally {
      operation.current = null
      setPhase(null)
    }
  }

  function importArchive(file: File) {
    setReplaceFile(null)
    void perform('import', async signal => {
      const { inspectPythonProject } = await import('../compute/pythonProject')
      const imported = await inspectPythonProject(file, signal)
      const libraryId = await onArchiveImported?.(file)
      signal.throwIfAborted()
      const entry = preferredEntry(imported.scripts, imported.root)
      setProject({ ...imported, file, libraryId })
      setEdits({})
      setAssistantUndo(null)
      setNewFiles([])
      setView('project')
      setActive(entry)
      setEntry(entry)
      setPreviews({})
      setPreviewError(null)
      setOutputOpen(true)
      setOutputExpanded(false)
      setComparisonSettings(comparisonContext?.settings)
      setComparisonMethod('unified')
      setInspection(null)
      setResultContext(undefined)
      setFileQuery('')
      setTabs([entry])
      setReport(null)
      setComparisonRows([])
      setRunPath('')
      setNewFile(false)
      setOutputTab('summary')
      setExplorerOpen(true)
    })
  }

  const receiveArchive = useEffectEvent((file: File) => {
    if (operation.current) return
    if (dirty) setReplaceFile(file)
    else importArchive(file)
  })
  useEffect(() => {
    if (!incomingArchive || handledArchive.current === incomingArchive) return
    handledArchive.current = incomingArchive
    receiveArchive(incomingArchive.file)
  }, [incomingArchive])

  function startRun(kind: 'script' | 'comparison') {
    setRunKind(kind)
    setRunPath(entry)
    setReport(null)
    setComparisonRows([])
    setResultContext(undefined)
    revealOutput('summary')
  }

  async function prepareEntry(signal: AbortSignal) {
    if (!project || !comparisonContext || !comparisonSettings?.symbol) throw new Error('请选择回测标的。')
    const settings = comparisonSettings
    const owner = comparisonContext.ownerId
    if (settings.start && settings.end && Date.parse(settings.start) >= Date.parse(settings.end)) {
      throw new Error('结束时间必须晚于开始时间。')
    }
    if (!Number.isFinite(settings.initial_capital) || settings.initial_capital <= 0) throw new Error('初始资金必须大于零。')
    const { prepareProjectPlan } = await import('../compute/pythonProject')
    const payload = {
      ...settings, strategy_name: project.file.name.replace(/\.zip$/i, ''), params: {},
      execution_model: effectiveMethod, adjustment: settings.data_source === 'huggingface' ? 'raw' : 'auto',
    }
    const [prepared, statuses] = await Promise.all([
      prepareComparison(payload, signal, (bars, datasetId, runSignal) => prepareProjectPlan(project.file, entry, edits, bars, datasetId, runSignal)),
      api.backtestEngines(signal).catch(() => undefined),
    ])
    signal.throwIfAborted()
    return { file: project.file, entry, edits, settings, method: effectiveMethod, owner,
      prepared, engines: checkComparisonEngines(payload, statuses) }
  }

  function inspectComparison() {
    if (!project || !entry || !comparisonContext || scriptOnly) return
    void perform('check', async signal => {
      setInspection(null)
      outputScroll.current?.scrollTo?.({ top: 0 })
      setInspection(await prepareEntry(signal))
    })
  }

  function compareProject() {
    if (!project || !entry || !comparisonContext) return
    if (!comparisonSettings?.symbol && !scriptOnly) { revealOutput('settings'); return }
    void perform('run', async signal => {
      startRun('comparison')
      if (scriptOnly) {
        setComparisonRows(comparisonEngines.map(engine => ({ engine, status: 'skipped', error: scriptComparisonReason })))
        return
      }
      setComparisonRows(comparisonEngines.map(engine => ({ engine, status: 'pending' })))
      try {
        const inspected = checked ?? await prepareEntry(signal)
        setInspection(inspected)
        const { barCount, from, to, method, datasetId } = inspected.prepared
        setResultContext({ barCount, from, to, method, datasetId })
        await runPreparedComparison(inspected.prepared, signal, setComparisonRows, inspected.owner, inspected.engines)
      } catch (reason) {
        if (!signal.aborted && reason instanceof MarketUnavailableError) {
          setComparisonRows([])
        } else {
          const detail = comparisonError(reason, '入口准备失败。')
          setComparisonRows(comparisonEngines.map(engine => ({ engine, status: signal.aborted ? 'cancelled' : 'error',
            error: signal.aborted ? undefined : detail })))
        }
        throw reason
      }
    })
  }

  function run() {
    if (!project || !entry) return
    void perform('run', async signal => {
      startRun('script')
      const { runPythonProject } = await import('../compute/pythonProject')
      const completed = await runPythonProject(project.file, entry, edits, signal)
      setReport(completed)
      setMessage(completed.summaries.length ? '回测完成' : '入口脚本运行结束')
    })
  }

  function runPrimary() {
    if (comparisonContext) compareProject()
    else run()
  }

  function applySuggestion(file: string, next: string) {
    if (file !== active || source === undefined || editorLocked) return
    setAssistantUndo({ file, source })
    edit(next)
  }

  function exportProject() {
    if (!project) return
    void perform('export', async signal => {
      const { exportPythonProject } = await import('../compute/pythonProject')
      const archive = dirty ? await exportPythonProject(project.file, edits, signal) : project.file
      downloadFile(archive, project.file.name)
      setMessage('项目 ZIP 已导出')
    })
  }

  function saveProject() {
    if (!project?.libraryId || !onArchiveImported || !dirty) return
    const { libraryId } = project
    void perform('save', async signal => {
      const { savePythonProject } = await import('../compute/pythonProject')
      const saved = await savePythonProject(project.file, edits, signal)
      signal.throwIfAborted()
      await onArchiveImported(saved.file, libraryId)
      setProject({ ...saved, libraryId })
      setNewFiles([])
      setEdits({})
      setMessage('项目已保存')
    })
  }

  function edit(next: string) {
    setEdits(current => {
      if (!Object.hasOwn(project?.sources ?? {}, active) || next !== project?.sources[active]) return { ...current, [active]: next }
      const cleaned = { ...current }
      delete cleaned[active]
      return cleaned
    })
  }

  function createFile() {
    const path = newPath.trim()
    const fullPath = prefix + path
    if (!path.endsWith('.py') || fullPath.length > 500 || path.includes('\0') || path.includes('\\') || path.includes(':') || path.split('/').some(part => ['', '.', '..', '__MACOSX', '__pycache__', '.DS_Store'].includes(part))) {
      setNewFileError('请输入项目内的 Python 路径，例如 signals.py 或 lib/signals.py')
      return
    }
    if (paths.some(other => other === fullPath || other.startsWith(fullPath + '/') || fullPath.startsWith(other + '/'))) {
      setNewFileError('文件路径已存在，或与目录冲突')
      return
    }
    setEdits(current => ({ ...current, [fullPath]: '' }))
    setNewFiles(current => [...current, fullPath])
    setFileQuery('')
    openFile(fullPath)
    setNewFile(false)
    setNewPath('')
  }

  return {
    explorerId, operation, editor, gutter, highlight, activeTab, outputScroll, outputPane,
    comparisonRows, comparisonSettings, setComparisonSettings, setComparisonMethod, resultContext,
    project, edits, entry, setEntry, active, fileQuery, setFileQuery, deferredQuery, previewError,
    setPreviewError, setPreviewAttempt, outputOpen, setOutputOpen, outputExpanded, setOutputExpanded,
    view, setView, archiveError, setArchiveError, tabs, phase, report, runPath, runKind, message, error,
    setError, explorerOpen, setExplorerOpen, newFile, setNewFile, newPath, setNewPath, newFileError,
    setNewFileError, outputTab, setOutputTab, assistantReplacement, setAssistantReplacement,
    assistantUndo, setAssistantUndo, editorLocked, dirty, paths, tree, scripts, prefix, source,
    preview, canPreview, entryGroups, scriptOnly, effectiveMethod, checked, matchedPaths, runLabel,
    activeName, relativePath, parentPath, highlighted, lineNumbers, replaceFile, setReplaceFile,
    leavingProject, setLeavingProject, revealOutput, openFile, closeTab, importArchive,
    inspectComparison, compareProject, run, runPrimary, applySuggestion, exportProject, saveProject,
    edit, createFile, compact, comparisonContext, children, draftToolbar, draftConfiguration,
    typeControl, draftFilename, draftDirty, importDisabled, onOpenArchive, onBackToLibrary,
    onArchiveImported,
  }
}

export type ProjectModel = ReturnType<typeof usePythonProject>
