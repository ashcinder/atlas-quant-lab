import { type CSSProperties } from 'react'
import { Braces, Check, ChevronRight, FileCode2, FileText, Folder, FolderArchive, FolderOpen, LoaderCircle, PanelLeft, Plus, Search, X } from 'lucide-react'
import { type ProjectModel, type TreeNode } from './usePythonProject'

export function ProjectFileIcon({ path, size = 14 }: { path: string; size?: number }) {
  const Icon = path.endsWith('.py') ? FileCode2 : /\.jsonl?$/i.test(path) ? Braces : FileText
  return <Icon size={size} aria-hidden="true" />
}

function FileTree({ nodes, active, edits, openFile, depth = 0 }: {
  nodes: Map<string, TreeNode>; active: string; edits: Record<string, string>; openFile: (path: string) => void; depth?: number
}) {
  const sorted = [...nodes.values()].sort((a, b) => Number(!!b.children) - Number(!!a.children) || a.name.localeCompare(b.name))
  const indent = { '--tree-indent': `${depth * 12}px` } as CSSProperties
  return <ul>{sorted.map(node => <li key={node.path}>
    {node.children ? <details open={node.hasCode}>
      <summary style={indent}><ChevronRight size={12} /><Folder size={14} /><span>{node.name}</span></summary>
      <FileTree nodes={node.children} active={active} edits={edits} openFile={openFile} depth={depth + 1} />
    </details> : <button type="button" style={indent} className="project-file-row" title={node.path}
      aria-current={node.path === active ? 'true' : undefined} onClick={() => openFile(node.path)}>
      <ProjectFileIcon path={node.path} />
      <span>{node.name}</span>{Object.hasOwn(edits, node.path) ? <i aria-label="已修改" /> : null}
    </button>}
  </li>)}</ul>
}

export function ProjectExplorer({ model }: { model: ProjectModel }) {
  const {
    explorerId, operation, comparisonRows, project, edits, active, fileQuery, setFileQuery,
    deferredQuery, view, setView, phase, report, runPath, explorerOpen, setExplorerOpen, newFile,
    setNewFile, newPath, setNewPath, newFileError, setNewFileError, tree, prefix, matchedPaths,
    revealOutput, openFile, createFile, draftFilename, draftDirty, importDisabled, onOpenArchive,
  } = model

  return <aside className="project-explorer" aria-label="文件资源管理器" hidden={view === 'project' && !explorerOpen}>
    <header>
      <strong>文件</strong>
      {view === 'draft' ? <button type="button" aria-expanded={explorerOpen} aria-controls={explorerId} title={explorerOpen ? '收起文件树' : '展开文件树'}
        aria-label={explorerOpen ? '收起文件树' : '展开文件树'} onClick={() => setExplorerOpen(value => !value)}><PanelLeft size={16} /></button> : null}
    </header>
    <div id={explorerId} className="project-explorer-body" hidden={!explorerOpen}>
      <div className="project-explorer-actions">
        {phase === 'import'
          ? <button type="button" onClick={() => operation.current?.abort()}><LoaderCircle size={14} className="spin" /> 取消导入</button>
          : <button type="button" disabled={!!phase || importDisabled} onClick={onOpenArchive}><FolderOpen size={15} /> 打开项目 ZIP</button>}
        {project ? <label className="project-file-search">
          <Search size={14} aria-hidden="true" />
          <input type="search" aria-label="搜索项目文件" placeholder="搜索文件名或路径" value={fileQuery} onChange={event => setFileQuery(event.target.value)} />
        </label> : null}
      </div>
      <div className="project-tree-scroll">
        {draftFilename ? <>
          <div className="project-tree-group">策略草稿</div>
          <button type="button" className="project-file-row project-draft-row" aria-current={view === 'draft' ? 'true' : undefined} onClick={() => setView('draft')}>
            <FileCode2 size={14} /><span>{draftFilename}</span>{draftDirty ? <i aria-label="已修改" /> : null}
          </button>
        </> : null}
        {project ? <div className="project-tree-project">
          <div className="project-tree-group">
            <FolderArchive size={14} /><span title={project.file.name}>{project.file.name.replace(/\.zip$/i, '')}</span>
            <button type="button" title="新建 Python 文件" aria-label="新建 Python 文件" disabled={!!phase}
              onClick={() => { setNewFile(true); setNewPath(''); setNewFileError('') }}><Plus size={15} /></button>
          </div>
          {newFile ? <form onSubmit={event => { event.preventDefault(); createFile() }}>
            <input aria-label="新建文件路径" autoFocus placeholder="例如 lib/signals.py" value={newPath} onChange={event => setNewPath(event.target.value)} />
            <button type="submit">新建</button><button type="button" aria-label="取消新建" onClick={() => setNewFile(false)}><X size={14} /></button>
            {newFileError ? <p role="alert">{newFileError}</p> : null}
          </form> : null}
          {runPath && view === 'draft' && (phase === 'run' || report || comparisonRows.length > 0) ? <div className="project-explorer-actions">
            <button type="button" onClick={() => { openFile(runPath); revealOutput('summary') }}>{phase === 'run' ? <><LoaderCircle size={14} className="spin" /> 查看正在运行的回测</> : <><Check size={14} /> 查看最近的回测</>}</button>
          </div> : null}
          {deferredQuery ? matchedPaths.length ? <ul className="project-search-results">{matchedPaths.map(path => <li key={path}>
            <button type="button" className="project-file-row" aria-current={view === 'project' && active === path ? 'true' : undefined}
              title={path.slice(prefix.length)} onClick={() => openFile(path)}>
              <ProjectFileIcon path={path} /><span><strong>{path.split('/').at(-1)}</strong><small>{path.slice(prefix.length)}</small></span>
            </button>
          </li>)}</ul> : <p className="project-search-empty">找不到匹配的文件</p>
            : <FileTree nodes={tree} active={view === 'project' ? active : ''} edits={edits} openFile={openFile} />}
        </div> : null}
      </div>
    </div>
  </aside>
}
