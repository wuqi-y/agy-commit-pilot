import {
  CheckSquare,
  ChevronDown,
  ChevronRight,
  FolderGit2,
  FolderOpen,
  Minus,
  Plus,
  RotateCcw,
  Square
} from 'lucide-react';
import { useState } from 'react';
import type { GitFileItem, ProjectItem, RepoState } from '../types';

interface Props {
  repoState: RepoState | null;
  projects: ProjectItem[];
  selectedFile: { path: string; scope: 'staged' | 'unstaged' | 'untracked' } | null;
  busy: boolean;
  pickingDir: boolean;
  onSelectProject: (item: ProjectItem) => void;
  onPickDirectory: () => void;
  onSelectFile: (file: GitFileItem) => void;
  onStageFiles: (paths: string[]) => void;
  onUnstageFiles: (paths: string[]) => void;
  onStageAll: () => void;
  onUnstageAll: () => void;
  onDiscardFile: (file: GitFileItem) => void;
}

export function FileTreePane({
  repoState,
  projects,
  selectedFile,
  busy,
  pickingDir,
  onSelectProject,
  onPickDirectory,
  onSelectFile,
  onStageFiles,
  onUnstageFiles,
  onStageAll,
  onUnstageAll,
  onDiscardFile
}: Props) {
  const [stagedOpen, setStagedOpen] = useState(true);
  const [changesOpen, setChangesOpen] = useState(true);

  if (!repoState) {
    const gitProjects = projects.filter((p) => p.isGitRepo);
    return (
      <aside className="cp-sidebar">
        <div className="cp-pane-head">源代码管理</div>
        <div className="cp-empty">
          <div style={{ marginBottom: 10 }}>请选择一个当前项目或本地 Git 仓库目录</div>
          <div className="cp-empty-actions">
            {gitProjects.slice(0, 5).map((item) => (
              <button
                key={`${item.source}:${item.path}`}
                type="button"
                className="cp-btn cp-btn-sm"
                style={{ justifyContent: 'flex-start', width: '100%' }}
                disabled={busy || pickingDir}
                onClick={() => onSelectProject(item)}
                title={item.repoRoot || item.path}
              >
                <FolderGit2 size={13} color="var(--cp-accent)" style={{ flexShrink: 0 }} />
                <span className="cp-file-name" style={{ textAlign: 'left' }}>{item.name}</span>
                {item.isCurrent && <span className="cp-tag cp-tag-accent">当前</span>}
              </button>
            ))}
            <button
              type="button"
              className="cp-btn cp-btn-primary cp-btn-sm"
              style={{ width: '100%' }}
              disabled={busy || pickingDir}
              onClick={onPickDirectory}
            >
              <FolderOpen size={13} />
              <span>{pickingDir ? '正在打开文件系统...' : '从文件系统选择目录'}</span>
            </button>
          </div>
        </div>
      </aside>
    );
  }

  const changeItems = [...repoState.unstaged, ...repoState.untracked];
  const totalPending = changeItems.length;
  const totalAll = repoState.staged.length + totalPending;

  const renderRow = (item: GitFileItem, isStaged: boolean) => {
    const active = selectedFile?.path === item.path && selectedFile?.scope === item.scope;
    const statusLabel = item.status === '?' ? 'U' : item.status;
    return (
      <div
        key={`${item.scope}:${item.path}`}
        className="cp-file-row"
        data-active={active ? 'true' : 'false'}
        onClick={() => onSelectFile(item)}
        title={item.path}
      >
        <button
          type="button"
          className="cp-btn cp-btn-icon"
          disabled={busy}
          title={isStaged ? '取消暂存 (git restore --staged)' : '暂存此文件 (git add)'}
          onClick={(e) => {
            e.stopPropagation();
            if (isStaged) onUnstageFiles([item.path]);
            else onStageFiles([item.path]);
          }}
        >
          {isStaged ? <CheckSquare size={14} color="var(--cp-success)" /> : <Square size={14} />}
        </button>

        <span className="cp-file-name">{item.path}</span>

        {(item.insertions > 0 || item.deletions > 0) && (
          <span className="cp-file-stats">
            {item.insertions > 0 && <span className="cp-ins">+{item.insertions}</span>}
            {item.insertions > 0 && item.deletions > 0 && ' '}
            {item.deletions > 0 && <span className="cp-del">-{item.deletions}</span>}
          </span>
        )}

        <div className="cp-file-row-actions">
          {!isStaged && (
            <button
              type="button"
              className="cp-btn cp-btn-icon cp-btn-danger"
              disabled={busy}
              title="丢弃此文件本地改动"
              onClick={(e) => {
                e.stopPropagation();
                onDiscardFile(item);
              }}
            >
              <RotateCcw size={12} />
            </button>
          )}
          <button
            type="button"
            className="cp-btn cp-btn-icon"
            disabled={busy}
            title={isStaged ? '取消暂存' : '暂存更改'}
            onClick={(e) => {
              e.stopPropagation();
              if (isStaged) onUnstageFiles([item.path]);
              else onStageFiles([item.path]);
            }}
          >
            {isStaged ? <Minus size={12} /> : <Plus size={12} />}
          </button>
        </div>

        <span className="cp-status-tag" data-status={item.status}>
          {statusLabel}
        </span>
      </div>
    );
  };

  return (
    <aside className="cp-sidebar">
      <div className="cp-pane-head">
        <span>变更文件 ({totalAll})</span>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            className="cp-btn cp-btn-sm"
            disabled={busy || totalPending === 0}
            onClick={onStageAll}
            title="git add -A"
          >
            <Plus size={12} /> 全部暂存
          </button>
          <button
            type="button"
            className="cp-btn cp-btn-sm"
            disabled={busy || repoState.staged.length === 0}
            onClick={onUnstageAll}
            title="取消全部暂存"
          >
            <Minus size={12} /> 取消
          </button>
        </div>
      </div>

      <div className="cp-file-scroll">
        <div className="cp-section">
          <div
            className="cp-section-header"
            role="button"
            tabIndex={0}
            onClick={() => setStagedOpen((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setStagedOpen((v) => !v);
              }
            }}
          >
            <span className="cp-section-chevron">
              {stagedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </span>
            <span className="cp-section-title">暂存的更改</span>
            <div className="cp-section-right">
              {repoState.staged.length > 0 && (
                <button
                  type="button"
                  className="cp-section-action"
                  disabled={busy}
                  title="全部取消暂存"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUnstageAll();
                  }}
                >
                  <Minus size={13} />
                </button>
              )}
              <span className="cp-count-badge">{repoState.staged.length}</span>
            </div>
          </div>
          {stagedOpen && (
            <div className="cp-section-body">
              {repoState.staged.length === 0 ? (
                <div className="cp-section-empty">暂无已暂存文件</div>
              ) : (
                repoState.staged.map((item) => renderRow(item, true))
              )}
            </div>
          )}
        </div>

        <div className="cp-section">
          <div
            className="cp-section-header"
            role="button"
            tabIndex={0}
            onClick={() => setChangesOpen((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setChangesOpen((v) => !v);
              }
            }}
          >
            <span className="cp-section-chevron">
              {changesOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </span>
            <span className="cp-section-title">更改</span>
            <div className="cp-section-right">
              {totalPending > 0 && (
                <button
                  type="button"
                  className="cp-section-action"
                  disabled={busy}
                  title="暂存所有更改 (git add -A)"
                  onClick={(e) => {
                    e.stopPropagation();
                    onStageAll();
                  }}
                >
                  <Plus size={13} />
                </button>
              )}
              <span className="cp-count-badge">{totalPending}</span>
            </div>
          </div>
          {changesOpen && (
            <div className="cp-section-body">
              {totalPending === 0 ? (
                <div className="cp-section-empty">工作区无未暂存更改</div>
              ) : (
                changeItems.map((item) => renderRow(item, false))
              )}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
