import { BarChart3, Trash2 } from 'lucide-react'
import { formatPercent } from '../format'
import { labMultiEngineLabels, multiJobEngine, multiJobStatus } from '../lab-strategy-types'
import type { LabRunSummary } from '../lab-strategy-types'
import { LabRunSettings } from './LabBacktestForm'
import { LabMultiBacktestResult } from './LabMultiBacktest'
import { ResultsPanel } from './ResultsPanel'
import { BacktestComparison } from './BacktestComparison'
import { comparisonLabels } from '../compute/compareBacktests'
import { displayTime, type HistoryBatch } from './labSessionHelpers'
import { type LabSession } from './useLabSession'
import type { labRunActions } from './labRunActions'

interface RunViewProps {
  session: LabSession
  actions: ReturnType<typeof labRunActions>
}

function historyBatches(rows: LabRunSummary[]) {
  const groups = new Map<string, HistoryBatch>()
  for (const row of rows) {
    const key = row.comparison_id ?? row.id
    const group = groups.get(key)
    if (group) group.rows.push(row)
    else groups.set(key, { key, first: row, rows: [row] })
  }
  return [...groups.values()]
}

export function LabHistory({ session, actions }: RunViewProps) {
  const {
    running, result, historyOpen, history, historyError, setHistoryError, setHistoryAttempt,
    setDeleteCandidate, deletingHistory, deleteHistoryError, setDeleteHistoryError, job, jobs, jobsError,
    setJobsError, setJobsAttempt, releases, multi, readOnly,
  } = session
  const { openJob, openRun } = actions

  return <>
    {readOnly && releases.length > 0 ? <section className="lab-history" aria-label="关联运行版本">
      <h2>关联运行版本</h2>
      <ul>{releases.map(release => <li key={release.id}>
        <strong>v{release.version}</strong> · 草稿修订 {release.lab_revision ?? '未关联'} · {release.published ? '已公开' : '私有版本'}
        <p className="lab-form-note">已有运行版本保留，不从历史策略页面创建、发布或启动新实例。</p>
      </li>)}</ul>
    </section> : null}
    {historyOpen && multi ? <section className="lab-history" aria-labelledby="lab-history-heading">
      <h2 id="lab-history-heading">历史回测</h2>
      {jobsError ? <div className="lab-error" role="alert">{jobsError}<button onClick={() => { setJobsError(''); setJobsAttempt(value => value + 1) }}>重试</button></div>
        : jobs === null ? <p role="status">正在读取回测任务…</p>
        : jobs.length ? <div className="lab-table-scroll"><table className="lab-table lab-history-table">
          <thead><tr><th scope="col">运行时间</th><th scope="col">引擎</th><th scope="col">修订</th><th scope="col">状态</th><th scope="col">操作</th></tr></thead>
          <tbody>{jobs.map(row => <tr key={row.id} className={job?.id === row.id ? 'lab-active-run' : undefined}>
            <td><time dateTime={row.created_at}>{displayTime.format(new Date(row.created_at))}</time></td>
            <td>{labMultiEngineLabels[multiJobEngine(row)]}</td>
            <td>{row.revision}</td><td>{multiJobStatus[row.status]}</td>
            <td><button onClick={() => void openJob(row)} aria-label={`查看 ${displayTime.format(new Date(row.created_at))} 的回测`}>查看</button></td>
          </tr>)}</tbody>
        </table></div> : <p>创建的任务会出现在这里。</p>}
    </section> : historyOpen ? <section className="lab-history" aria-labelledby="lab-history-heading">
      <h2 id="lab-history-heading">历史回测</h2>
      {deleteHistoryError ? <p role="alert" className="lab-error">{deleteHistoryError}</p> : null}
      {historyError ? <div role="alert" className="lab-error">{historyError}<button onClick={() => { setHistoryError(''); setHistoryAttempt(value => value + 1) }}>重试</button></div>
        : history === null ? <p role="status">正在读取历史回测…</p>
        : history.length ? <div className="lab-table-scroll"><table className="lab-table lab-history-table">
          <thead><tr><th scope="col">运行时间</th><th scope="col">框架报告</th><th scope="col">操作</th></tr></thead>
          <tbody>{historyBatches(history).map(batch => <tr key={batch.key} className={batch.rows.some(row => row.id === result?.run_id) ? 'lab-active-run' : undefined}>
            <td><time dateTime={batch.first.created_at}>{displayTime.format(new Date(batch.first.created_at))}</time></td>
            <td>{batch.first.comparison_id ? `${batch.rows.length} / 3 · ${batch.first.execution_model === 'unified' ? '统一撮合' : '独立撮合'}`
              : `${comparisonLabels[batch.first.engine ?? batch.first.settings.backtest_engine ?? 'atlas']} · ${formatPercent(batch.first.total_return)}`}</td>
            <td><button disabled={running || deletingHistory} onClick={() => void openRun(batch)} aria-label={`查看 ${displayTime.format(new Date(batch.first.created_at))} 的回测`}>查看</button>{' '}
              <button type="button" disabled={running || deletingHistory} onClick={() => { setDeleteHistoryError(''); setDeleteCandidate(batch) }}><Trash2 size={14} />删除</button></td>
          </tr>)}</tbody>
        </table></div> : <p>成功完成的回测会出现在这里。</p>}
    </section> : null}
  </>
}

export function LabResults({ session, actions }: RunViewProps) {
  const {
    comparisons, retryComparison, saving, running, runError, result, setInspectorView,
    selectedRun, job, previousSuccess, pollError, loadingRun, multi, runDisabledReason,
    singleResultStale, multiResultStale, ownerId,
  } = session
  const { runSingle } = actions

  const canRetryWithUnified = !running && !singleResultStale && !loadingRun && retryComparison?.method === 'native'
    && retryComparison.request.data_source === 'auto' && retryComparison.request.interval === '1d'
    && comparisons.some(row => row.result?.data_source === 'rqalpha-sina')
    && comparisons.some(row => row.engine === 'rqalpha' && row.status === 'error' && row.error?.includes('涨跌停参考'))

  const singleResultNotice = singleResultStale ? '结果对应运行时的代码和参数，当前修改尚未回测。'
    : selectedRun?.historical ? '正在查看历史回测快照。' : ''
  const hasLocalReport = comparisons.some(row => row.result?.compute?.storage_status === 'local')

  return <section className="lab-results">
    {runError ? <div className="lab-error" role="alert">
      <span>{runError}</span>
      {!multi ? <button type="button" onClick={() => setInspectorView('settings')}>调整回测设置</button> : null}
    </div> : null}
    {multi ? <>
      {pollError && <p className="lab-error" role="alert">{pollError}</p>}
      {multiResultStale && <p className="lab-form-note">任务使用已保存的历史快照，当前修改尚未回测。</p>}
      {loadingRun ? <p role="status">正在读取回测快照…</p> : job ? <LabMultiBacktestResult job={job} ownerId={ownerId} /> : <p>保存并提交后，任务和结果可在历史回测中重新打开。</p>}
      {previousSuccess && previousSuccess.id !== job?.id && (runError || job?.status === 'failed') && <details className="lab-original-settings">
        <summary>上次成功的回测结果</summary><LabMultiBacktestResult job={previousSuccess} ownerId={ownerId} />
      </details>}
    </> : <>
      {singleResultNotice && <p className="lab-form-note">{singleResultNotice}</p>}
      {canRetryWithUnified && <div className="lab-preview-note lab-source-tools">
        <p>统一撮合保留本次行情、日期和策略信号，三框架共用成交规则，不模拟涨跌停、T+1 或公司行动。</p>
        <button type="button" disabled={!!runDisabledReason || saving}
          onClick={() => void runSingle({ ...retryComparison, method: 'unified',
            request: { ...retryComparison.request, execution_model: 'unified' } })}>用统一撮合重跑三框架</button>
      </div>}
      {!running && comparisons.some(row => row.result) && !selectedRun?.historical
        ? <p className="lab-preview-note">{hasLocalReport
          ? '有报告暂存于浏览器。可在顶部「回测历史」中重试同步，同步后会显示在本策略的历史回测中。'
          : '已将完成的报告保存到「历史回测」。'}</p> : null}
      {selectedRun && <details className="lab-original-settings">
        <summary>本次运行参数和源码摘要</summary>
        {selectedRun.source_sha256 && <code>{selectedRun.source_sha256}</code>}
        {result?.compute?.dataset_ids?.length ? <p>行情版本 {result.compute.dataset_ids.join('、')}</p> : null}
        <LabRunSettings settings={selectedRun.historical ? selectedRun.settings : {
          ...selectedRun.settings, adjustment: selectedRun.settings.data_source === 'huggingface' ? 'raw' : 'auto',
        }} />
      </details>}
      {loadingRun ? <p role="status">正在读取回测快照…</p>
        : comparisons.length ? <BacktestComparison rows={comparisons} allowPublish={false} />
        : result ? <ResultsPanel result={result} loading={false} panelMode="normal" onPanelMode={() => undefined} controls={false} allowPublish={false} />
        : !running && !runError ? <div className="lab-result-empty">
          <BarChart3 size={22} aria-hidden="true" /><h2>还没有回测结果</h2>
          <p>运行后可按框架查看收益、回撤、净值曲线和交易记录。</p>
          <button type="button" onClick={() => setInspectorView('settings')}>前往回测设置</button>
        </div> : null}
    </>}
  </section>
}
