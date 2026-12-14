import { ArrowLeft, Bot, Check, ChevronRight, Download, FileCode2, FileText, MoreHorizontal, PanelLeft, PanelRight, Play, SlidersHorizontal, Square, X } from 'lucide-react'
import './python-project.css'
import { LabConfirmDialog } from './LabConfirmDialog'
import { type PythonProjectProps, usePythonProject } from './usePythonProject'
import { ProjectExplorer, ProjectFileIcon } from './ProjectExplorer'
import { ProjectOutput } from './ProjectOutput'

function entryOption(path: string, prefix: string) {
  const relative = path.slice(prefix.length)
  const separator = relative.lastIndexOf('/')
  return separator < 0 ? relative : relative.slice(separator + 1) + ' · ' + relative.slice(0, separator)
}

export default function PythonProjectWorkspace(props: PythonProjectProps) {
  const model = usePythonProject(props)
  const {
    explorerId, operation, editor, gutter, highlight, activeTab, comparisonSettings, project, edits,
    entry, setEntry, active, previewError, setPreviewError, setPreviewAttempt, outputOpen, setOutputOpen,
    outputExpanded, view, archiveError, setArchiveError, tabs, phase, message, explorerOpen,
    setExplorerOpen, outputTab, assistantReplacement, setAssistantReplacement, assistantUndo,
    setAssistantUndo, editorLocked, dirty, paths, scripts, prefix, source, preview, canPreview,
    entryGroups, activeName, relativePath, parentPath, highlighted, lineNumbers, replaceFile,
    setReplaceFile, leavingProject, setLeavingProject, revealOutput, openFile, closeTab, importArchive,
    run, runPrimary, applySuggestion, exportProject, saveProject, edit, compact, comparisonContext,
    children, draftToolbar, draftConfiguration, typeControl, importDisabled, onBackToLibrary,
    onArchiveImported,
  } = model

  return <div className={`strategy-code-workspace${compact && view === 'draft' ? ' is-embedded' : ''}${explorerOpen ? '' : ' is-explorer-closed'}${view === 'project' ? ' is-project-view' : ''}`}>
    {assistantReplacement ? <LabConfirmDialog title="替换当前代码？"
      description="生成建议后文件已有修改。应用建议会替换当前编辑内容。"
      confirmLabel="替换代码" onCancel={() => setAssistantReplacement(null)}
      onConfirm={() => { applySuggestion(assistantReplacement.file, assistantReplacement.source); setAssistantReplacement(null) }} /> : null}
    {leavingProject ? <LabConfirmDialog title="离开 ZIP 项目？" description="项目有未导出的修改。可以先导出 ZIP，再返回策略库。"
      confirmLabel="离开项目" destructive onCancel={() => setLeavingProject(false)}
      onConfirm={() => { setLeavingProject(false); onBackToLibrary?.() }}
      extraAction={<button type="button" disabled={!!phase} onClick={exportProject}>导出项目 ZIP</button>} /> : null}
    <header className="strategy-draft-header" hidden={view !== 'draft'} aria-label="策略草稿工具栏">
      {typeControl}
      {draftConfiguration}
      {draftToolbar}
    </header>
    <ProjectExplorer model={model} />

    <div className="strategy-workbench-main">
      {phase === 'import' ? <p className="project-workbench-feedback" role="status">正在读取项目 ZIP…</p> : null}
      {archiveError ? <div className="project-workbench-feedback" role="alert">
        <span>{archiveError}</span><button type="button" aria-label="关闭导入提示" onClick={() => setArchiveError('')}><X size={14} /></button>
      </div> : null}
      {replaceFile ? <div className="project-workbench-feedback" role="alert">
        <span>当前项目有修改。请先导出，或确认用新 ZIP 替换。</span>
        <button type="button" onClick={() => setReplaceFile(null)}>取消</button>
        <button type="button" disabled={!!phase} onClick={() => importArchive(replaceFile)}>替换项目</button>
        <button type="button" disabled={!!phase} onClick={exportProject}><Download size={14} /> 导出当前项目</button>
      </div> : null}
      <div className="strategy-draft-view" hidden={view !== 'draft'}>{children}</div>
      {project ? <section className="python-project-workspace" aria-label="Python 项目工作区" hidden={view !== 'project'}>
        <header className="project-document-bar">
          <div className="project-entry-area">
            <button type="button" className="project-icon-button" aria-expanded={explorerOpen} aria-controls={explorerId}
              aria-label={explorerOpen ? '收起文件树' : '展开文件树'} title={explorerOpen ? '收起文件树' : '展开文件树'}
              onClick={() => setExplorerOpen(value => !value)}><PanelLeft size={16} /></button>
            {onBackToLibrary ? <button className="project-icon-button" type="button" disabled={!!phase || importDisabled} aria-label="返回策略库" title="返回策略库"
              onClick={() => dirty ? setLeavingProject(true) : onBackToLibrary()}><ArrowLeft size={16} /></button> : null}
            <label className="project-entry-select">
              <span>运行入口</span>
              <select aria-label="运行入口" title={entry.slice(prefix.length)} value={entry} disabled={!!phase} onChange={event => { setEntry(event.target.value); openFile(event.target.value) }}>
                {entryGroups.filter(group => group.paths.length > 0).map(group => <optgroup key={group.label} label={group.label}>
                  {group.paths.map(path => <option key={path} value={path}>{entryOption(path, prefix)}</option>)}
                </optgroup>)}
              </select>
            </label>
          </div>
          <div className="project-document-actions">
            {typeControl}
            {phase === 'run' || phase === 'export' || phase === 'check' || phase === 'save'
              ? <button className="project-stop" type="button" onClick={() => operation.current?.abort()}><Square size={13} />停止</button>
              : <button className="project-run" type="button" disabled={!entry || !!phase} onClick={runPrimary}
                aria-keyshortcuts="Control+Enter Meta+Enter"><Play size={14} />{comparisonContext ? '运行三框架回测' : '运行项目脚本'}</button>}
            {comparisonContext && comparisonSettings ? <button type="button" disabled={!!phase} onClick={() => revealOutput('settings')}>
              <SlidersHorizontal size={14} /><span>回测设置</span>
            </button> : null}
            <button type="button" disabled={source === undefined} aria-pressed={outputOpen && outputTab === 'assistant'} onClick={() => revealOutput('assistant')}>
              <Bot size={15} /><span>AI 助手</span>
            </button>
            {onArchiveImported && project.libraryId ? <button type="button" disabled={!!phase || !dirty} onClick={saveProject}>
              <Check size={15} />保存项目
            </button> : null}
            <button type="button" className="project-icon-button" aria-expanded={outputOpen} aria-controls={`${explorerId}-output`}
              aria-label={outputOpen ? '隐藏回测输出' : '显示回测输出'} title={outputOpen ? '隐藏回测输出' : '显示回测输出'}
              onClick={() => outputOpen ? setOutputOpen(false) : revealOutput(outputTab)}><PanelRight size={16} /></button>
            <details className="project-actions-menu">
              <summary aria-label="项目操作" title="项目操作"><MoreHorizontal size={17} /></summary>
              <div>
                {comparisonContext ? <button type="button" disabled={!entry || !!phase} onClick={event => {
                  event.currentTarget.closest('details')?.removeAttribute('open')
                  run()
                }}><Play size={15} />运行项目脚本</button> : null}
                <button type="button" disabled={!!phase} onClick={event => {
                event.currentTarget.closest('details')?.removeAttribute('open')
                exportProject()
              }}><Download size={15} /> 导出项目 ZIP</button></div>
            </details>
          </div>
        </header>
        <div className={`project-workbench-grid${outputOpen ? ' has-output' : ''}${outputOpen && outputExpanded ? ' is-output-expanded' : ''}`}>
          <div className="project-code-panel">
            <div className="project-file-tabs" aria-label="已打开文件">
              {tabs.length ? tabs.map(path => <div key={path} ref={active === path ? activeTab : undefined} className={active === path ? 'is-active' : undefined}>
                <button type="button" aria-pressed={active === path} title={path.slice(prefix.length)} onClick={() => openFile(path)}>
                  <ProjectFileIcon path={path} /><span>{path.split('/').at(-1)}</span>{Object.hasOwn(edits, path) ? <span aria-label="已修改">•</span> : null}
                </button>
                <button type="button" aria-label={`关闭 ${path.slice(prefix.length)}`} onClick={() => closeTab(path)}><X size={13} /></button>
              </div>) : <span className="project-no-tabs">从文件列表打开文件</span>}
            </div>
            {active ? <div className="project-file-path" title={relativePath}>
              {parentPath ? <><span>{parentPath}</span><ChevronRight size={12} /></> : null}
              <strong>{activeName}</strong>
              {entry === active ? <small className="project-entry-badge">入口</small>
                : scripts.includes(active) ? <button type="button" className="project-entry-action" disabled={!!phase} onClick={() => setEntry(active)}>设为入口</button>
                  : typeof source !== 'string' ? <small>只读</small> : null}
            </div> : null}
            {typeof source === 'string' ? <div className="project-source">
              <pre ref={gutter} className="project-gutter" aria-hidden="true">{lineNumbers}</pre>
              <div className="project-editor-layer">
              <pre ref={highlight} className="project-highlight" aria-hidden="true">{highlighted}{'\n'}</pre>
              <textarea key={active} ref={editor} aria-label="项目 Python 源码" value={source} spellCheck={false} wrap="off" readOnly={editorLocked}
                onScroll={event => {
                  const { scrollTop, scrollLeft } = event.currentTarget
                  if (gutter.current) gutter.current.scrollTop = scrollTop
                  if (highlight.current) {
                    highlight.current.scrollTop = scrollTop
                    highlight.current.scrollLeft = scrollLeft
                  }
                }}
                onChange={event => edit(event.target.value)}
                onKeyDown={event => {
                  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); runPrimary() }
                  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                    event.preventDefault()
                    if (project.libraryId) saveProject()
                    else exportProject()
                  }
                  if (event.key === 'Tab' && !event.shiftKey && !editorLocked) {
                    event.preventDefault()
                    const { selectionStart, selectionEnd } = event.currentTarget
                    edit(source.slice(0, selectionStart) + '    ' + source.slice(selectionEnd))
                    requestAnimationFrame(() => editor.current?.setSelectionRange(selectionStart + 4, selectionStart + 4))
                  }
                }} />
              </div>
            </div> : canPreview ? <div className="project-file-preview" aria-label={`${activeName} 预览`}>
              {preview?.kind === 'text' ? <>
                {preview.truncated ? <p className="project-preview-note">预览前 512 KiB</p> : null}
                <pre tabIndex={0}>{preview.text || '空文件'}</pre>
              </> : <div className="project-editor-empty">
                {previewError?.path === active ? <>
                  <p role="alert">{previewError.message}</p>
                  <button type="button" onClick={() => { setPreviewError(null); setPreviewAttempt(count => count + 1) }}>重新读取</button>
                </> : preview ? <p>{preview.kind === 'encoding' ? '此文件不是 UTF-8 文本。' : '此文件包含二进制数据。'}</p>
                  : <p role="status">正在读取文件…</p>}
              </div>}
            </div> : <div className="project-editor-empty">
              {active ? <><FileText size={27} /><p>{active.endsWith('.py') ? '该文件使用其他编码，可以运行，编辑需要 UTF-8 源码。' : '此文件随项目提供，可导出 ZIP 后在本地打开。'}</p></>
                : <><FileCode2 size={27} /><p>从左侧打开文件。</p></>}
            </div>}
            <footer><span>{paths.length} 个文件</span>
              {assistantUndo?.file === active && !editorLocked ? <button type="button" onClick={() => {
                edit(assistantUndo.source)
                setAssistantUndo(null)
              }}>撤销替换</button> : null}{phase === 'save' ? <span role="status">正在保存项目…</span>
              : dirty ? <span>有未保存的修改</span> : message === '项目已保存' ? <span role="status">项目已保存</span> : null}</footer>
          </div>
          <ProjectOutput model={model} />
        </div>
      </section> : null}
    </div>
  </div>
}
