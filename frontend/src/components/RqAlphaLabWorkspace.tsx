import { lazy, Suspense, useState } from 'react'
import { ArrowLeft, ArrowRight, Code2, FolderArchive, LockKeyhole, Plus, Upload } from 'lucide-react'
import { multiJobStatus } from '../lab-strategy-types'
import type { LabDraft } from '../lab-strategy-types'
import { RqAlphaCodeWorkspace } from './RqAlphaCodeWorkspace'
import { LabBacktestForm } from './LabBacktestForm'
import { LabConfirmDialog } from './LabConfirmDialog'
import { LabMultiBacktestForm } from './LabMultiBacktest'
import { STRATEGY_LANGUAGES } from './strategy-languages'
import './lab-workbench.css'
import { comparisonLabels } from '../compute/compareBacktests'
import PythonProjectWorkspace from './PythonProjectWorkspace'
import { LabReportAnchor } from './LabReportAnchor'
import { displayTime } from './labSessionHelpers'
import { type LabWorkspaceProps, useLabSession } from './useLabSession'
import { useLabEditor } from './useLabEditor'
import { labRunActions } from './labRunActions'
import { LabHistory, LabResults } from './LabRunViews'

const BrowserProofPanel = lazy(() => import('./BrowserProofPanel').then(module => ({ default: module.BrowserProofPanel })))

const languageLabel = (language: LabDraft['language']) => STRATEGY_LANGUAGES.find(item => item.id === language)?.label ?? language

export function RqAlphaLabWorkspace(props: LabWorkspaceProps) {
  const { assets, typeControl } = props
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const session = useLabSession(props)
  const editor = useLabEditor(session)
  const {
    incomingArchive, setIncomingArchive, archiveInput, openedProject, archiveBusy, projectListError,
    items, listError, setListError, setListAttempt, draft, setDraft, record, editorKey, opening, saving,
    error, conflict, nextAction, running, runError, setRunError, inspectorView, setInspectorView,
    proofVisited, setProofVisited, setHistoryOpen, deleteCandidate, setDeleteCandidate,
    deletingHistory, setIndustryCheck, setIndustryAttempt, job, cancelling, setCapabilityCheck,
    setCapabilityAttempt, setCoverageCheck, coverageBusy, setCoverageBusy, loadingRun, fileInput,
    runRequest, coverageRequest, libraryBusy, libraryEntries, dirty, multi, isMulti, multiEngine,
    rqalpha, readOnly, industries, industryError, capability, capabilityError, coverage, inFlightJob,
    runningMulti, proofQuery, reportChoices, singleAdjustment, unavailable, runDisabledReason,
    resetEditor, ownerId, defaults,
  } = session
  const {
    requestExit, dismissExit, finishExit, newDraft, importNew, persistArchive, openProject, open,
    save, backToLibrary,
  } = editor
  const actions = labRunActions(session, editor)
  const { checkCoverage, runSingle, runMulti, cancelJob, deleteHistory } = actions

  // An open editor owns nested ZIP edits, proof workers and unsaved results.
  if (!props.active && !draft && !openedProject) return null

  return <main className="lab-workbench" aria-label="策略实验室">
    {deleteCandidate ? <LabConfirmDialog title="删除历史回测？"
      description={`将删除这次回测已保存的 ${deleteCandidate.rows.length} 份报告。`}
      confirmLabel="确认删除回测" destructive confirmDisabled={deletingHistory}
      onCancel={() => { if (!deletingHistory) setDeleteCandidate(null) }}
      onConfirm={() => void deleteHistory()} /> : null}
    <input ref={archiveInput} type="file" accept=".zip" hidden onChange={event => {
      const file = event.target.files?.[0]; event.target.value = ''
      if (!file || libraryBusy) return
      if (draft || openedProject) setIncomingArchive({ file })
      else void openProject(file)
    }} />
    {nextAction ? <LabConfirmDialog
      title="保存未完成的修改？"
      description={error || '源码或回测设置已修改。保存后可在当前账号继续编辑。'}
      confirmLabel="保存并离开" confirmDisabled={saving}
      onCancel={dismissExit}
      onConfirm={() => void save().then(ok => { if (ok) finishExit(nextAction) })}
      extraAction={<button disabled={saving} onClick={() => finishExit(nextAction)}>放弃修改</button>}
    /> : null}
    {props.active && <section className="lab-library" aria-labelledby="lab-library-heading" hidden={!!draft || !!openedProject}>
      <header className="lab-library-header">
        <div className="lab-library-title">{typeControl}<div><h1 id="lab-library-heading">我的策略</h1><p><LockKeyhole size={15} />单文件随账号保存，ZIP 项目保存在当前浏览器。</p></div></div>
        <div className="lab-command-actions">
          {props.templateEditor && <button type="button" aria-expanded={templatesOpen} onClick={() => setTemplatesOpen(value => !value)}>模板</button>}
          <input ref={fileInput} type="file" accept=".py,.js,.ts,.rs,.go,.java,.cs,.cpp,.r,.jl" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file && !libraryBusy) void importNew(file) }} />
          <button disabled={libraryBusy || items === null} onClick={() => fileInput.current?.click()}><Upload size={15} />导入代码</button>
          <button disabled={libraryBusy} onClick={() => archiveInput.current?.click()}>导入项目 ZIP</button>
          <button className="lab-primary" disabled={libraryBusy || items === null} onClick={() => resetEditor(newDraft())}><Plus size={16} />新建策略</button>
        </div>
      </header>
      {templatesOpen && props.templateEditor}
      {!draft && !openedProject && error ? <p className="lab-error" role="alert">{error}</p> : null}
      {listError ? <div className="lab-empty" role="alert"><p>{listError}</p><button onClick={() => { setListError(''); setListAttempt(value => value + 1) }}>重新加载</button></div> : null}
      {projectListError ? <p className="lab-error" role="alert">{projectListError}</p> : null}
      {archiveBusy ? <p className="lab-empty" role="status">正在校验 ZIP 项目…</p>
        : opening ? <p className="lab-empty" role="status">正在打开策略…</p>
          : items === null && !listError ? <p className="lab-empty" role="status">正在加载策略…</p> : null}
      {libraryEntries.length ? <div className="lab-table-scroll"><table className="lab-table">
        <thead><tr><th scope="col">策略名称</th><th scope="col">类型</th><th scope="col">最近修改</th></tr></thead>
        <tbody>{libraryEntries.map(row => {
          const { item } = row
          const isProject = row.type === 'project'
          const itemType = isProject ? 'ZIP 项目' : row.item.language === 'python'
            ? row.item.kind === 'multi_python' ? 'Python 策略' : '单标的 Python 策略' : '历史 ' + languageLabel(row.item.language) + ' 源码'
          return <tr className="lab-strategy-row" key={row.type + ':' + item.id} onClick={() => {
            if (libraryBusy) return
            if (row.type === 'project') void openProject(row.item)
            else void open(row.item.id)
          }}>
            <th scope="row"><button type="button" className="lab-strategy-row-link" disabled={libraryBusy}
              aria-label={`打开 ${item.name}`}>
              {isProject ? <FolderArchive size={16} /> : <Code2 size={16} />}<span>{item.name}</span><ArrowRight className="lab-row-chevron" size={15} />
            </button></th>
            <td>{itemType}</td><td><time dateTime={item.updated_at}>{displayTime.format(new Date(item.updated_at))}</time></td>
          </tr>
        })}</tbody>
      </table></div> : !libraryBusy && items !== null && !listError ? <div className="lab-empty"><Code2 size={27} /><h2>还没有策略</h2><p>新建策略，或导入源码和 ZIP 项目。</p></div> : null}
    </section>}
    {openedProject ? <PythonProjectWorkspace
      initialProject={openedProject} comparisonContext={{ settings: defaults, assets, ownerId }}
      draftDirty={false} draftToolbar={null} incomingArchive={incomingArchive} importDisabled={false}
      onOpenArchive={() => archiveInput.current?.click()} onArchiveImported={persistArchive} onBackToLibrary={backToLibrary}>
      {null}
    </PythonProjectWorkspace> : null}
    {draft ? <>
      {error ? <div className="lab-error" role="alert"><span>{error}</span>
        {conflict && record ? <button onClick={() => requestExit(() => void open(record.id))}>重新加载已保存版本</button> : null}
      </div> : null}
      {opening ? <p role="status" className="lab-empty">正在重新加载策略…</p> : null}
      {readOnly && <p className="lab-legacy-notice">旧版策略只读保留，可查看源码、下载和历史结果；不会转换为 RQAlpha 或重新执行。新策略请返回“我的策略”后新建。</p>}
      <PythonProjectWorkspace compact comparisonContext={{ settings: draft.kind === 'multi_python' ? defaults : draft.settings, assets, ownerId }} draftFilename="strategy.py" draftDirty={dirty} draftToolbar={null}
        incomingArchive={incomingArchive} importDisabled={running || saving} onOpenArchive={() => archiveInput.current?.click()} onArchiveImported={persistArchive} onBackToLibrary={backToLibrary}>
      <RqAlphaCodeWorkspace key={`${editorKey}:${multiEngine}`} draft={draft} ownerId={ownerId} readOnly={readOnly}
        navigation={<div className="lab-editor-navigation">
          {typeControl}
          <button type="button" aria-label="我的策略" title="返回我的策略" disabled={saving} onClick={backToLibrary}><ArrowLeft size={17} /></button>
          <h1 className="lab-editor-heading">{readOnly ? '查看历史策略' : record ? '编辑策略' : '新建策略'}</h1>
        </div>}
        sourceActions={<button type="button" disabled={running || saving} onClick={() => archiveInput.current?.click()}><FolderArchive size={15} />打开项目 ZIP</button>}
        onEdit={patch => setDraft(current => {
          if (!current || readOnly) return current
          if (current.kind === 'multi_python') {
            const { name = current.name, source = current.source } = patch
            return { ...current, name, source }
          }
          const { name = current.name, source = current.source, language = current.language } = patch
          return { ...current, name, source, language }
        })}
        packageB64={multi?.package_b64}
        engineId={isMulti ? multiEngine : undefined}
        runDisabledReason={runDisabledReason}
        onSave={() => void save()} onRun={() => void (multi ? runMulti() : runSingle())}
        inspectorView={inspectorView}
        onInspectorView={view => {
          setInspectorView(view)
          if (view === 'history') setHistoryOpen(true)
          if (view === 'proof') setProofVisited(true)
        }}
        proof={proofVisited ? <Suspense fallback={<p className="lab-proof-loading" role="status">正在加载本地证明工具…</p>}>
          <BrowserProofPanel key={JSON.stringify(proofQuery)} query={proofQuery} onSettings={() => setInspectorView('settings')} />
        </Suspense> : <p className="lab-proof-loading" />}
        anchor={<LabReportAnchor choices={reportChoices} multi={!!multi} preview={false}
          saved={!!record} dirty={dirty} busy={running || loadingRun}
          onHistory={() => { setInspectorView('history'); setHistoryOpen(true) }} />}
        runtimeActions={rqalpha ? <p className="lab-form-note">RQAlpha 历史回测不支持创建旧版运行版本、发布订阅、持续模拟或 Proof。</p> : null}
        runFeedback={<div className="lab-run-feedback">
          <span role="status">{multi
            ? running ? '正在提交回测…' : runError ? '回测未完成' : inFlightJob ? `回测${multiJobStatus[inFlightJob.status]}` : job ? multiJobStatus[job.status] : ''
            : running ? '正在运行回测…' : ''}</span>
          {!multi && running && <button type="button" onClick={() => { runRequest.current?.abort(); setRunError('本次回测已取消，可重新运行。') }}>取消回测</button>}
          {inFlightJob && <button type="button" disabled={cancelling} onClick={() => void cancelJob()}>{cancelling ? '取消中…' : '取消任务'}</button>}
        </div>}
        history={<LabHistory session={session} actions={actions} />}
        results={<LabResults session={session} actions={actions} />}
        dirty={dirty} saved={!!record} saving={saving} running={multi ? runningMulti : running}>
        <fieldset className="lab-readonly-settings" disabled={readOnly}>
          {draft.kind === 'multi_python'
            ? <LabMultiBacktestForm value={draft.settings} assets={assets} coverage={coverage?.data ?? null} coverageError={coverage?.error ?? ''}
                coverageBusy={coverageBusy} onCoverage={() => void checkCoverage()} readOnly={readOnly}
                industries={industries} industryError={industryError} capabilities={capability}
                onReloadIndustries={() => { setIndustryCheck(null); setIndustryAttempt(value => value + 1) }}
                onChange={patch => {
                  if (readOnly) return
                  coverageRequest.current?.abort(); setCoverageBusy(false); setCoverageCheck(null)
                  setDraft(current => current?.kind === 'multi_python' ? { ...current, settings: { ...current.settings, ...patch } } : current)
                }} />
            : <LabBacktestForm value={draft.settings} assets={assets} lockedAdjustment={singleAdjustment} onChange={patch => setDraft(current => current && current.kind !== 'multi_python' ? { ...current, settings: { ...current.settings, ...patch } } : current)} />}
        </fieldset>
        {multi && (capabilityError || capability?.available === false) ? <div className="lab-settings-coverage lab-source-tools">
          <button type="button" onClick={() => { setCapabilityCheck(null); setCapabilityAttempt(value => value + 1) }}>重试环境检查</button>
        </div> : null}
        {!multi ? <div className="lab-settings-coverage">
          {unavailable.length ? <p><strong>当前标的与行情配置不支持：</strong>{unavailable.map(engine => comparisonLabels[engine.engine]).join('、')}。要尝试全部三个框架，可选沪深 A 股与历史快照。</p> : null}
          {!record ? <p>首次运行会保存新策略，完成的报告会进入历史回测。</p>
            : dirty ? <p>回测使用当前代码和设置，历史回测会保留此次快照。</p> : null}
        </div> : null}
      </RqAlphaCodeWorkspace>
      </PythonProjectWorkspace>
    </> : null}
  </main>
}
