import { BarChart3, Bot, Check, Download, LoaderCircle, Maximize2, Minimize2, Play, Terminal, X } from 'lucide-react'
import { BacktestComparison } from './BacktestComparison'
import { ProjectComparisonSetup } from './ProjectComparisonSetup'
import { ProjectReportDetails } from './ProjectReportDetails'
import { StrategyCodeAssistant } from './StrategyCodeAssistant'
import { downloadFile, type ProjectModel } from './usePythonProject'

export function ProjectOutput({ model }: { model: ProjectModel }) {
  const {
    explorerId, outputScroll, outputPane, comparisonRows, comparisonSettings, setComparisonSettings,
    setComparisonMethod, resultContext, entry, active, outputOpen, setOutputOpen,
    outputExpanded, setOutputExpanded, phase, report, runPath, runKind, message, error, setError,
    outputTab, setOutputTab, setAssistantReplacement, editorLocked, prefix, source, scriptOnly,
    effectiveMethod, checked, runLabel, activeName, revealOutput, inspectComparison, compareProject, run,
    applySuggestion, comparisonContext,
  } = model

  return <aside ref={outputPane} id={`${explorerId}-output`} className="project-output" aria-label="项目回测结果" hidden={!outputOpen}>
    <header className="project-output-heading">
      <strong>{outputTab === 'assistant' ? <Bot size={16} /> : <BarChart3 size={16} />}{outputTab === 'assistant' ? '策略工具' : '回测输出'}</strong>
      <div className="project-output-actions">
        <button type="button" className="project-icon-button" aria-pressed={outputExpanded}
          aria-label={outputExpanded ? '还原回测输出' : '放大回测输出'} title={outputExpanded ? '还原回测输出' : '放大回测输出'}
          onClick={() => setOutputExpanded(value => !value)}>{outputExpanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
        <button type="button" className="project-icon-button" aria-label="关闭回测输出" title="关闭回测输出" onClick={() => setOutputOpen(false)}><X size={16} /></button>
      </div>
    </header>
    <div className="project-output-tabs" aria-label="输出视图">
      <button type="button" aria-pressed={outputTab === 'summary'} onClick={() => setOutputTab('summary')}>结果</button>
      {comparisonContext && comparisonSettings ? <button type="button" aria-pressed={outputTab === 'settings'} onClick={() => setOutputTab('settings')}>回测设置</button> : null}
      <button type="button" aria-pressed={outputTab === 'assistant'} onClick={() => setOutputTab('assistant')}>助手</button>
    </div>
    <div ref={outputScroll} className="project-output-scroll">
      {outputTab === 'assistant' ? source === undefined ? <div className="project-output-empty"><strong>请选择一个可编辑的 Python 文件</strong></div>
        : <StrategyCodeAssistant key={active} code={source} language="python" ownerId={comparisonContext?.ownerId}
          fileName={activeName} bounded={false} disabled={editorLocked} onClose={() => setOutputTab('summary')}
          onApply={(next, baseline) => {
            if (source !== baseline) setAssistantReplacement({ file: active, source: next })
            else applySuggestion(active, next)
          }} />
        : outputTab === 'settings' && comparisonContext && comparisonSettings ? <ProjectComparisonSetup
        entry={entry.slice(prefix.length)} scriptOnly={scriptOnly} method={effectiveMethod} busy={!!phase} preparing={phase === 'check'}
        settings={comparisonSettings} assets={comparisonContext.assets} error={error || (message === '已停止' ? message : undefined)}
        checked={checked?.prepared} engines={checked?.engines}
        onMethod={method => { setError(''); setComparisonMethod(method) }}
        onSettings={patch => { setError(''); setComparisonSettings(value => value && ({ ...value, ...patch })) }}
      /> : <>
        {runPath ? <div className="project-run-context">
          <span>{runLabel}</span>
          <strong title={runPath.slice(prefix.length)}>{runPath.split('/').at(-1)}</strong>
        </div> : null}
        {phase === 'run' ? <p className="project-run-status" role="status"><LoaderCircle className="spin" size={14} />正在{runKind === 'script' ? '运行脚本' : '回测'}…</p> : null}
        {message && message !== '项目已保存' ? <p className="project-run-status" role="status"><Check size={14} />{message}</p> : null}
        {error ? <div className="python-project-error" role="alert">
          <pre>{error}</pre>
          {runKind === 'comparison' && comparisonContext ? <button type="button" className="project-report-download"
            onClick={() => revealOutput('settings')}>调整回测设置</button> : null}
        </div> : null}
        <BacktestComparison context={resultContext} rows={comparisonRows} compact />
        {runKind === 'comparison' && scriptOnly && comparisonRows.length > 0 ? <button className="project-report-download"
          type="button" disabled={!!phase} onClick={run}><Play size={14} />运行项目脚本</button> : null}
          {report ? <>
            {report.summaries.length ? <ProjectReportDetails report={report} /> : <p>脚本已结束。可以下载报告查看项目输出。</p>}
          </> : null}
        {!runPath && !phase && !error && !message ? <div className="project-output-empty">
          <Terminal size={22} aria-hidden="true" />
          <strong>{comparisonContext && scriptOnly ? '项目组合回测' : '等待运行'}</strong>
          <p>{comparisonContext && scriptOnly ? '此入口有自己的组合回测，三框架需要可对比的仓位信号。'
            : comparisonContext ? '选择入口和回测设置，查看三个框架各自的结果。' : '选择入口，运行项目脚本以查看输出。'}</p>
          {comparisonContext && scriptOnly ? <button type="button" className="project-report-download" onClick={run}><Play size={14} />运行项目脚本</button> : null}
        </div> : null}
      </>}
    </div>
    {outputTab === 'settings' ? <footer className="project-output-footer">
      {scriptOnly ? <div className="project-comparison-commands">
          <button type="button" disabled={!!phase || !entry} onClick={compareProject}>查看框架可用性</button>
          <button type="button" className="project-run" disabled={!!phase || !entry} onClick={run}><Play size={14} />运行项目脚本</button>
        </div>
        : <div className="project-comparison-commands">
          <button type="button" disabled={!!phase || !entry || !comparisonSettings?.symbol} onClick={inspectComparison}>{checked ? '重新检查' : '检查配置'}</button>
          <button type="button" className="project-run" disabled={!!phase || !entry || !comparisonSettings?.symbol} onClick={compareProject}>
            <Play size={14} />运行三框架回测
          </button>
        </div>}
    </footer> : outputTab === 'summary' && report ? <footer className="project-output-footer">
      <button className="project-report-download" type="button" onClick={() => downloadFile(report.archive, (runPath.split('/').at(-1) ?? '项目').replace(/\.py$/, '') + '-回测报告.zip')}><Download size={15} /> 下载报告</button>
    </footer> : null}
  </aside>
}
