import { Check, ChevronDown, Folder, FolderGit2, FolderOpen, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectItem } from '../types';

interface Props {
  projects: ProjectItem[];
  activeRepo: string;
  busy: boolean;
  pickingDir: boolean;
  onSelectProject: (item: ProjectItem) => void;
  onSelectCustomPath: (path: string) => void;
  onPickDirectory: () => void;
  onRefreshProjects: () => Promise<void> | void;
}

function shortenPath(fullPath: string): string {
  if (!fullPath) return '';
  return fullPath.replace(/^\/Users\/[^/]+/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~');
}

export function RepoSelector({
  projects,
  activeRepo,
  busy,
  pickingDir,
  onSelectProject,
  onSelectCustomPath,
  onPickDirectory,
  onRefreshProjects
}: Props) {
  const [open, setOpen] = useState(false);
  const [customPath, setCustomPath] = useState('');
  const [refreshingList, setRefreshingList] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const activeItem = useMemo(
    () =>
      projects.find((p) => p.repoRoot && p.repoRoot === activeRepo) ||
      projects.find((p) => p.path === activeRepo) ||
      null,
    [projects, activeRepo]
  );

  const antigravityProjects = useMemo(
    () => projects.filter((p) => p.source === 'workspace' || p.source === 'project'),
    [projects]
  );

  const recentOnlyProjects = useMemo(
    () => projects.filter((p) => p.source === 'recent' || p.source === 'manual'),
    [projects]
  );

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleToggle = () => {
    const next = !open;
    setOpen(next);
    if (next) {
      Promise.resolve(onRefreshProjects()).catch(() => {});
    }
  };

  const handleManualRefresh = async () => {
    setRefreshingList(true);
    try {
      await onRefreshProjects();
    } finally {
      setRefreshingList(false);
    }
  };

  const triggerLabel = activeItem
    ? activeItem.name
    : activeRepo
      ? activeRepo.split(/[\\/]/).pop() || activeRepo
      : '选择项目 / 仓库...';

  const renderProjectRow = (item: ProjectItem) => {
    const targetPath = item.repoRoot || item.path;
    const isSelected = Boolean(activeRepo && item.repoRoot && item.repoRoot === activeRepo);

    return (
      <button
        key={`${item.source}:${item.path}`}
        type="button"
        className="cp-repo-item"
        data-active={isSelected ? 'true' : 'false'}
        data-nongit={item.isGitRepo ? 'false' : 'true'}
        disabled={busy}
        onClick={() => {
          setOpen(false);
          onSelectProject(item);
        }}
        title={targetPath}
      >
        <div className="cp-repo-item-icon">
          {item.isGitRepo ? (
            <FolderGit2 size={14} color={isSelected ? 'var(--cp-accent)' : 'var(--cp-text-muted)'} />
          ) : (
            <Folder size={14} color="var(--cp-text-subtle)" />
          )}
        </div>
        <div className="cp-repo-item-body">
          <div className="cp-repo-item-head">
            <span className="cp-repo-item-name">{item.name}</span>
            {item.isCurrent && <span className="cp-tag cp-tag-accent">当前</span>}
            {!item.isGitRepo && <span className="cp-tag">非 Git</span>}
          </div>
          <div className="cp-repo-item-path">{shortenPath(targetPath)}</div>
        </div>
        {isSelected && <Check size={14} color="var(--cp-accent)" style={{ flexShrink: 0 }} />}
      </button>
    );
  };

  return (
    <div className="cp-repo-selector" ref={rootRef}>
      <button
        type="button"
        className="cp-btn cp-repo-trigger"
        disabled={busy || pickingDir}
        onClick={handleToggle}
        title={activeRepo || '选择当前 Antigravity 项目或本地 Git 仓库'}
      >
        <FolderGit2 size={14} color="var(--cp-accent)" style={{ flexShrink: 0 }} />
        <span className="cp-repo-trigger-label">{triggerLabel}</span>
        {activeItem?.isCurrent && <span className="cp-tag cp-tag-accent">当前</span>}
        <ChevronDown size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
      </button>

      <button
        type="button"
        className="cp-btn cp-btn-sm"
        disabled={busy || pickingDir}
        onClick={onPickDirectory}
        title="唤醒系统文件选择器，选取本地 Git 仓库目录"
      >
        <FolderOpen size={13} />
        <span>{pickingDir ? '选择中...' : '选择目录'}</span>
      </button>

      {open && (
        <div className="cp-repo-popover">
          <div className="cp-repo-popover-head">
            <span>当前项目与仓库</span>
            <button
              type="button"
              className="cp-btn cp-btn-icon"
              disabled={refreshingList}
              onClick={handleManualRefresh}
              title="重新扫描 Antigravity 项目列表"
            >
              <RefreshCw size={12} className={refreshingList ? 'cp-spin' : ''} />
            </button>
          </div>

          <div className="cp-repo-list">
            {antigravityProjects.length > 0 && (
              <div className="cp-repo-section">
                <div className="cp-repo-section-title">当前项目 ({antigravityProjects.length})</div>
                {antigravityProjects.map(renderProjectRow)}
              </div>
            )}

            {recentOnlyProjects.length > 0 && (
              <div className="cp-repo-section">
                <div className="cp-repo-section-title">最近使用</div>
                {recentOnlyProjects.map(renderProjectRow)}
              </div>
            )}

            {projects.length === 0 && (
              <div className="cp-muted" style={{ padding: '10px 8px', textAlign: 'center' }}>
                暂未发现项目，请点击下方从文件系统选择目录
              </div>
            )}
          </div>

          <div className="cp-repo-popover-foot">
            <button
              type="button"
              className="cp-btn"
              style={{ width: '100%' }}
              disabled={busy || pickingDir}
              onClick={() => {
                setOpen(false);
                onPickDirectory();
              }}
            >
              <FolderOpen size={14} />
              <span>{pickingDir ? '正在等待系统文件选择...' : '从文件系统选择目录...'}</span>
            </button>

            <form
              style={{ display: 'flex', gap: 6 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (customPath.trim()) {
                  onSelectCustomPath(customPath.trim());
                  setCustomPath('');
                  setOpen(false);
                }
              }}
            >
              <input
                className="cp-input"
                style={{ flex: 1, minWidth: 0 }}
                value={customPath}
                onChange={(e) => setCustomPath(e.target.value)}
                placeholder="或输入本地 Git 仓库路径..."
              />
              <button
                type="submit"
                className="cp-btn cp-btn-sm"
                disabled={busy || !customPath.trim()}
              >
                切换
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
