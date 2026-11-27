import {
  applyDocumentTheme,
  applyHostStyleVariables,
  useApp
} from '@modelcontextprotocol/ext-apps/react';
import { ArrowUpFromLine, FolderGit2, GitBranch, RefreshCw, Settings } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CommitEditor } from './components/CommitEditor';
import { DiffViewer } from './components/DiffViewer';
import { EngineBadge } from './components/EngineBadge';
import { FileTreePane } from './components/FileTreePane';
import { RepoSelector } from './components/RepoSelector';
import { SettingsModal } from './components/SettingsModal';
import type {
  BootstrapPayload,
  EngineAvailability,
  EngineInfo,
  GitFileItem,
  PluginConfig,
  PresetPrompt,
  ProjectItem,
  RepoState,
  UpdateInfo
} from './types';

function extractStructured<T>(result: unknown): T {
  const r = result as { isError?: boolean; structuredContent?: T & { error?: string }; content?: Array<{ text?: string }> };
  if (r?.isError) {
    const msg = r.structuredContent?.error || r.content?.[0]?.text || '操作失败';
    throw new Error(msg);
  }
  if (!r?.structuredContent) {
    throw new Error('服务端未返回结构化结果');
  }
  return r.structuredContent;
}

export function App() {
  const [boot, setBoot] = useState<BootstrapPayload | null>(null);
  const [repoState, setRepoState] = useState<RepoState | null>(null);
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [repos, setRepos] = useState<string[]>([]);
  const [activeRepo, setActiveRepo] = useState<string>('');
  const [pickingDir, setPickingDir] = useState(false);
  const [selectedFile, setSelectedFile] = useState<GitFileItem | null>(null);
  const [diffText, setDiffText] = useState('');
  const [loadingDiff, setLoadingDiff] = useState(false);

  const [config, setConfig] = useState<PluginConfig | null>(null);
  const [presets, setPresets] = useState<PresetPrompt[]>([]);
  const [availability, setAvailability] = useState<EngineAvailability>({
    appLsAvailable: false,
    appLsSource: null,
    agyCliAvailable: false,
    agyBinPath: null
  });
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo>({
    currentVersion: '0.1.0',
    sourceVersion: null,
    mode: 'copy',
    sourceRoot: '',
    hasUpdate: false,
    reason: ''
  });

  const [scope, setScope] = useState<'auto' | 'staged' | 'all'>('auto');
  const [commitMessage, setCommitMessage] = useState('');
  const [lastEngineInfo, setLastEngineInfo] = useState<EngineInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [generatingRepos, setGeneratingRepos] = useState<Record<string, boolean>>({});
  const [pushingRepos, setPushingRepos] = useState<Record<string, boolean>>({});
  const [committing, setCommitting] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [banner, setBanner] = useState<{
    kind: 'error' | 'success' | 'info';
    text: string;
    canPush?: boolean;
  } | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(268);
  const [editorHeight, setEditorHeight] = useState(250);
  const [draggingSplit, setDraggingSplit] = useState<'vertical' | 'horizontal' | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const bootstrapReceivedRef = useRef(false);
  const silentRefreshedRef = useRef(false);
  const activeRepoRef = useRef('');
  const repoSwitchSeqRef = useRef(0);
  const draftByRepoRef = useRef<
    Map<string, { message: string; lastEngineInfo: EngineInfo | null; scope: 'auto' | 'staged' | 'all' }>
  >(new Map());
  const currentDraftRef = useRef({ message: commitMessage, lastEngineInfo, scope });
  currentDraftRef.current = { message: commitMessage, lastEngineInfo, scope };

  const generating = Boolean(repoState?.repoRoot && generatingRepos[repoState.repoRoot]);
  const pushing = Boolean(repoState?.repoRoot && pushingRepos[repoState.repoRoot]);

  const applyBootstrap = useCallback((payload: BootstrapPayload) => {
    bootstrapReceivedRef.current = true;
    setBoot(payload);
    setConfig(payload.config);
    setPresets(payload.presets);
    setProjects(payload.projects || []);
    setRepos(payload.repos);
    const nextRepo = payload.activeRepo || '';
    activeRepoRef.current = nextRepo;
    setActiveRepo(nextRepo);
    setRepoState(payload.repoState);
    setAvailability(payload.engineAvailability);
    setUpdateInfo(payload.updateInfo);
    if (payload.repoError) {
      setBanner({ kind: 'error', text: payload.repoError });
    }
  }, []);

  const { app, isConnected, error } = useApp({
    appInfo: { name: 'Commit Pilot', version: '0.1.0' },
    capabilities: {},
    onAppCreated: (instance) => {
      instance.ontoolresult = (result) => {
        try {
          const payload = extractStructured<BootstrapPayload>(result);
          if (payload && 'presets' in payload) {
            applyBootstrap(payload);
          }
        } catch (err) {
          setBanner({ kind: 'error', text: (err as Error).message });
        }
      };
      instance.onhostcontextchanged = (ctx) => {
        if (ctx.theme) applyDocumentTheme(ctx.theme);
        if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      };
    }
  });

  useEffect(() => {
    if (!app || !isConnected) return;
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

    if (!boot && !bootstrapReceivedRef.current) {
      // Short grace period for host ontoolresult; server deduplicates warm/in-flight bootstrap.
      const timer = setTimeout(() => {
        if (bootstrapReceivedRef.current) return;
        app
          .callServerTool({ name: 'app_bootstrap', arguments: {} })
          .then((res) => applyBootstrap(extractStructured<BootstrapPayload>(res)))
          .catch((err) => setBanner({ kind: 'error', text: (err as Error).message }));
      }, 25);
      return () => clearTimeout(timer);
    }
  }, [app, isConnected, boot, applyBootstrap]);

  const startVerticalResize = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingSplit('vertical');
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      if (!mainRef.current) return;
      const rect = mainRef.current.getBoundingClientRect();
      const maxWidth = Math.min(540, Math.max(240, rect.width - 260));
      const next = Math.max(180, Math.min(maxWidth, ev.clientX - rect.left));
      setSidebarWidth(next);
    };

    const onUp = () => {
      setDraggingSplit(null);
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, []);

  const startHorizontalResize = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingSplit('horizontal');
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      if (!workspaceRef.current) return;
      const rect = workspaceRef.current.getBoundingClientRect();
      const maxHeight = Math.max(200, rect.height - 130);
      const next = Math.max(165, Math.min(maxHeight, rect.bottom - ev.clientY));
      setEditorHeight(next);
    };

    const onUp = () => {
      setDraggingSplit(null);
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, []);

  const callTool = useCallback(
    async <T,>(name: string, args: Record<string, unknown>): Promise<T> => {
      if (!app) throw new Error('尚未连接到 MCP 宿主');
      const res = await app.callServerTool({ name, arguments: args });
      return extractStructured<T>(res);
    },
    [app]
  );

  const loadFileDiff = useCallback(
    async (repoRoot: string, file: GitFileItem) => {
      setLoadingDiff(true);
      try {
        const res = await callTool<{ diff: string }>('app_get_file_diff', {
          repoPath: repoRoot,
          filePath: file.path,
          scope: file.scope
        });
        setDiffText(res.diff || '');
      } catch (err) {
        setBanner({ kind: 'error', text: (err as Error).message });
      } finally {
        setLoadingDiff(false);
      }
    },
    [callTool]
  );

  const applyRepoTransition = useCallback((nextState: RepoState) => {
    const prevRepo = activeRepoRef.current;
    const nextRepo = nextState.repoRoot;
    const switched = Boolean(prevRepo !== nextRepo);

    if (switched) {
      if (prevRepo) {
        draftByRepoRef.current.set(prevRepo, { ...currentDraftRef.current });
      }
      const restored = draftByRepoRef.current.get(nextRepo);
      setCommitMessage(restored?.message ?? '');
      setLastEngineInfo(restored?.lastEngineInfo ?? null);
      setScope(restored?.scope ?? 'auto');
      setSelectedFile(null);
      setDiffText('');
    }

    activeRepoRef.current = nextRepo;
    setRepoState(nextState);
    setActiveRepo(nextRepo);
    return switched;
  }, []);

  const refreshRepo = useCallback(
    async (targetRepo = activeRepo, { silent = false }: { silent?: boolean } = {}) => {
      if (!targetRepo) return;
      const seq = silent ? repoSwitchSeqRef.current : ++repoSwitchSeqRef.current;
      if (!silent) {
        setBusy(true);
        setBanner(null);
      }
      try {
        const res = await callTool<{
          repoState: RepoState;
          recentRepos: string[];
          projects?: ProjectItem[];
          repos?: string[];
          engineAvailability: EngineAvailability;
        }>('app_get_repo_state', { repoPath: targetRepo });

        if (silent) {
          if (seq !== repoSwitchSeqRef.current || res.repoState.repoRoot !== activeRepoRef.current) {
            return;
          }
        } else if (seq !== repoSwitchSeqRef.current) {
          return;
        }

        const switched = applyRepoTransition(res.repoState);
        setAvailability(res.engineAvailability);
        if (res.projects) setProjects(res.projects);
        setRepos((prev) => [...new Set([res.repoState.repoRoot, ...(res.repos || []), ...res.recentRepos, ...prev])]);

        if (!switched && selectedFile) {
          const allFiles = [
            ...res.repoState.staged,
            ...res.repoState.unstaged,
            ...res.repoState.untracked
          ];
          const match =
            allFiles.find((f) => f.path === selectedFile.path && f.scope === selectedFile.scope) ||
            allFiles.find((f) => f.path === selectedFile.path) ||
            null;
          setSelectedFile(match);
          if (match) await loadFileDiff(res.repoState.repoRoot, match);
          else setDiffText('');
        }
      } catch (err) {
        if (!silent) {
          setBanner({ kind: 'error', text: (err as Error).message });
        }
      } finally {
        if (!silent && seq === repoSwitchSeqRef.current) {
          setBusy(false);
        }
      }
    },
    [activeRepo, applyRepoTransition, callTool, loadFileDiff, selectedFile]
  );

  useEffect(() => {
    if (!app || !isConnected || !boot || silentRefreshedRef.current) return;
    if (boot.preloaded && (boot.preloadedAgeMs ?? 0) > 1500 && boot.activeRepo) {
      silentRefreshedRef.current = true;
      refreshRepo(boot.activeRepo, { silent: true }).catch(() => {});
    }
  }, [app, isConnected, boot, refreshRepo]);

  const handleRefreshProjects = useCallback(async () => {
    const res = await callTool<{ projects: ProjectItem[]; repos: string[] }>('app_list_projects', {});
    setProjects(res.projects || []);
    if (res.repos) setRepos(res.repos);
  }, [callTool]);

  const handleSelectProject = useCallback(
    async (item: ProjectItem) => {
      if (!item.isGitRepo || !item.repoRoot) {
        setBanner({
          kind: 'info',
          text: `项目「${item.name}」当前不是 Git 仓库（未找到 .git）：${item.path}。请先初始化 Git 或选择其他仓库。`
        });
        return;
      }
      await refreshRepo(item.repoRoot);
    },
    [refreshRepo]
  );

  const handlePickDirectory = useCallback(async () => {
    setPickingDir(true);
    setBanner(null);
    try {
      const res = await callTool<{
        cancelled?: boolean;
        path?: string | null;
        repoRoot?: string | null;
        isGitRepo?: boolean;
        repoState?: RepoState;
        recentRepos?: string[];
        projects?: ProjectItem[];
        repos?: string[];
        engineAvailability?: EngineAvailability;
      }>('app_pick_directory', { defaultPath: activeRepo || undefined });

      if (res.cancelled) return;
      if (!res.isGitRepo || !res.repoRoot || !res.repoState) {
        setBanner({
          kind: 'error',
          text: `所选目录不是 Git 仓库（未找到 .git）：${res.path || ''}`
        });
        return;
      }

      repoSwitchSeqRef.current += 1;
      applyRepoTransition(res.repoState);
      if (res.projects) setProjects(res.projects);
      if (res.engineAvailability) setAvailability(res.engineAvailability);
      setRepos((prev) => [
        ...new Set([res.repoRoot!, ...(res.repos || []), ...(res.recentRepos || []), ...prev])
      ]);
    } catch (err) {
      setBanner({ kind: 'error', text: (err as Error).message });
    } finally {
      setPickingDir(false);
    }
  }, [activeRepo, applyRepoTransition, callTool]);

  const handleSelectFile = async (file: GitFileItem) => {
    setSelectedFile(file);
    if (repoState) {
      await loadFileDiff(repoState.repoRoot, file);
    }
  };

  const applyStageResult = async (nextState: RepoState) => {
    setRepoState(nextState);
    if (selectedFile) {
      const allFiles = [...nextState.staged, ...nextState.unstaged, ...nextState.untracked];
      const match =
        allFiles.find((f) => f.path === selectedFile.path && f.scope === selectedFile.scope) ||
        allFiles.find((f) => f.path === selectedFile.path) ||
        null;
      setSelectedFile(match);
      if (match) await loadFileDiff(nextState.repoRoot, match);
      else setDiffText('');
    }
  };

  const handleStageFiles = async (paths: string[]) => {
    if (!repoState) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await callTool<{ repoState: RepoState }>('app_git_stage', {
        repoPath: repoState.repoRoot,
        paths
      });
      await applyStageResult(res.repoState);
    } catch (err) {
      setBanner({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleUnstageFiles = async (paths: string[]) => {
    if (!repoState) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await callTool<{ repoState: RepoState }>('app_git_unstage', {
        repoPath: repoState.repoRoot,
        paths
      });
      await applyStageResult(res.repoState);
    } catch (err) {
      setBanner({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleStageAll = async () => {
    if (!repoState) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await callTool<{ repoState: RepoState }>('app_git_stage', {
        repoPath: repoState.repoRoot,
        all: true
      });
      await applyStageResult(res.repoState);
    } catch (err) {
      setBanner({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleUnstageAll = async () => {
    if (!repoState) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await callTool<{ repoState: RepoState }>('app_git_unstage', {
        repoPath: repoState.repoRoot,
        all: true
      });
      await applyStageResult(res.repoState);
    } catch (err) {
      setBanner({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleDiscardFile = async (file: GitFileItem) => {
    if (!repoState) return;
    if (!window.confirm(`确定丢弃文件 ${file.path} 的未暂存修改？此操作不可撤销。`)) {
      return;
    }
    setBusy(true);
    setBanner(null);
    try {
      const res = await callTool<{ repoState: RepoState }>('app_git_discard', {
        repoPath: repoState.repoRoot,
        paths: [file.path],
        untracked: file.scope === 'untracked'
      });
      await applyStageResult(res.repoState);
    } catch (err) {
      setBanner({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleGenerate = async (targetRepo = repoState?.repoRoot) => {
    if (!targetRepo) return;
    const requestedScope = scope;
    setGeneratingRepos((prev) => ({ ...prev, [targetRepo]: true }));
    setBanner(null);
    try {
      const res = await callTool<{
        message: string;
        engineInfo: EngineInfo;
        history: PluginConfig['history'];
      }>('app_generate_commit', {
        repoPath: targetRepo,
        scope: requestedScope
      });
      setConfig((prev) => (prev ? { ...prev, history: res.history } : prev));
      if (activeRepoRef.current === targetRepo) {
        setCommitMessage(res.message);
        setLastEngineInfo(res.engineInfo);
      } else {
        const existingDraft = draftByRepoRef.current.get(targetRepo);
        draftByRepoRef.current.set(targetRepo, {
          message: res.message,
          lastEngineInfo: res.engineInfo,
          scope: existingDraft?.scope ?? requestedScope
        });
      }
    } catch (err) {
      if (activeRepoRef.current === targetRepo) {
        setBanner({ kind: 'error', text: (err as Error).message });
      }
    } finally {
      setGeneratingRepos((prev) => {
        const next = { ...prev };
        delete next[targetRepo];
        return next;
      });
    }
  };

  const handleStageAllAndGenerate = async () => {
    if (!repoState) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await callTool<{ repoState: RepoState }>('app_git_stage', {
        repoPath: repoState.repoRoot,
        all: true
      });
      await applyStageResult(res.repoState);
      await handleGenerate(res.repoState.repoRoot);
    } catch (err) {
      setBanner({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleCommit = async (amend: boolean) => {
    if (!repoState) return;
    setCommitting(true);
    setBanner(null);
    try {
      const res = await callTool<{ sha: string; subject: string; state: RepoState }>(
        'app_git_commit',
        {
          repoPath: repoState.repoRoot,
          message: commitMessage,
          amend
        }
      );
      setRepoState(res.state);
      setSelectedFile(null);
      setDiffText('');
      setCommitMessage('');
      draftByRepoRef.current.set(res.state.repoRoot, {
        message: '',
        lastEngineInfo: null,
        scope
      });
      setLastEngineInfo(null);
      setBanner({
        kind: 'success',
        text: `提交成功：${res.sha} - ${res.subject}`,
        canPush: Boolean(res.state.hasRemote)
      });
    } catch (err) {
      setBanner({ kind: 'error', text: (err as Error).message });
    } finally {
      setCommitting(false);
    }
  };

  const handlePush = async (targetRepo = repoState?.repoRoot) => {
    if (!targetRepo) return;
    setPushingRepos((prev) => ({ ...prev, [targetRepo]: true }));
    setBanner(null);
    try {
      const res = await callTool<{
        remote: string;
        branch: string;
        upstream: string;
        upstreamSet: boolean;
        output: string;
        state: RepoState;
      }>('app_git_push', {
        repoPath: targetRepo,
        setUpstream: true
      });
      if (activeRepoRef.current === targetRepo) {
        setRepoState(res.state);
      }
      setBanner({
        kind: 'success',
        text: `推送成功：${res.branch} → ${res.upstream}`
      });
    } catch (err) {
      if (activeRepoRef.current === targetRepo) {
        setBanner({ kind: 'error', text: (err as Error).message });
      }
    } finally {
      setPushingRepos((prev) => {
        const next = { ...prev };
        delete next[targetRepo];
        return next;
      });
    }
  };

  const repoHistory = useMemo(() => {
    if (!config || !repoState?.repoRoot) return [];
    return config.history.filter((item) => item.repoPath === repoState.repoRoot);
  }, [config, repoState?.repoRoot]);

  if (error) {
    return <div className="cp-empty">连接失败：{error.message}</div>;
  }

  if (!isConnected || !config) {
    return (
      <div className="cp-app">
        <header className="cp-topbar">
          <div className="cp-topbar-left">
            <div className="cp-brand">
              <FolderGit2 size={16} color="var(--cp-accent)" />
              <span>Commit Pilot</span>
            </div>
            <span className="cp-pill">正在连接并预加载仓库...</span>
          </div>
        </header>
        <main
          className="cp-main"
          style={{ ['--cp-sidebar-width' as string]: `${sidebarWidth}px` }}
        >
          <aside className="cp-sidebar">
            <div className="cp-pane-head">源代码管理</div>
            <div style={{ padding: 10, display: 'grid', gap: 8 }}>
              <div className="cp-skeleton" style={{ height: 26 }} />
              <div className="cp-skeleton" style={{ height: 20, width: '82%' }} />
              <div className="cp-skeleton" style={{ height: 20, width: '70%' }} />
              <div className="cp-skeleton" style={{ height: 20, width: '90%' }} />
            </div>
          </aside>
          <div className="cp-splitter-v" />
          <div
            className="cp-workspace"
            style={{ ['--cp-editor-height' as string]: `${editorHeight}px` }}
          >
            <section className="cp-diff-panel">
              <div className="cp-pane-head">Diff 预览</div>
              <div style={{ padding: 14, display: 'grid', gap: 8 }}>
                <div className="cp-skeleton" style={{ height: 16, width: '48%' }} />
                <div className="cp-skeleton" style={{ height: 14, width: '86%' }} />
                <div className="cp-skeleton" style={{ height: 14, width: '76%' }} />
              </div>
            </section>
            <div className="cp-splitter-h" />
            <section className="cp-commit-panel">
              <div className="cp-skeleton" style={{ height: 30, width: 160 }} />
              <div className="cp-skeleton" style={{ height: 96 }} />
            </section>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="cp-app">
      <header className="cp-topbar">
        <div className="cp-topbar-left">
          <div className="cp-brand">
            <FolderGit2 size={16} color="var(--cp-accent)" />
            <span>Commit Pilot</span>
          </div>

          <RepoSelector
            projects={projects}
            activeRepo={activeRepo}
            busy={busy || committing}
            pickingDir={pickingDir}
            onSelectProject={handleSelectProject}
            onSelectCustomPath={(path) => refreshRepo(path)}
            onPickDirectory={handlePickDirectory}
            onRefreshProjects={handleRefreshProjects}
          />

          {repoState && (
            <>
              <span className="cp-pill">
                <GitBranch size={12} />
                <span>{repoState.branch}</span>
                {(repoState.ahead > 0 || repoState.behind > 0) && (
                  <span>
                    ↑{repoState.ahead} ↓{repoState.behind}
                  </span>
                )}
              </span>

              <button
                type="button"
                className={`cp-btn cp-btn-sm ${
                  repoState.hasRemote && (repoState.ahead > 0 || !repoState.hasUpstream)
                    ? 'cp-btn-primary'
                    : ''
                }`.trim()}
                disabled={!repoState.hasRemote || pushing || busy || committing}
                onClick={() => handlePush()}
                title={
                  !repoState.hasRemote
                    ? '当前仓库尚未配置远程仓库（remote）'
                    : repoState.hasUpstream
                      ? `推送到 ${repoState.upstream}`
                      : `首次推送分支 ${repoState.branch} 并关联远程仓库`
                }
              >
                <ArrowUpFromLine size={13} />
                <span>
                  {pushing
                    ? '推送中...'
                    : repoState.ahead > 0
                      ? `Push ↑${repoState.ahead}`
                      : 'Push'}
                </span>
              </button>
            </>
          )}
        </div>

        <div className="cp-topbar-right">
          <EngineBadge config={config} availability={availability} lastEngineInfo={lastEngineInfo} />

          <button
            type="button"
            className="cp-btn cp-btn-sm"
            disabled={busy || !activeRepo}
            onClick={() => refreshRepo(activeRepo)}
          >
            <RefreshCw size={13} /> 刷新
          </button>

          <button
            type="button"
            className="cp-btn cp-btn-sm"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings size={13} /> 配置
            {updateInfo.hasUpdate && <span className="cp-dot cp-dot-app" />}
          </button>
        </div>
      </header>

      {banner && (
        <div style={{ padding: '8px 14px 0' }}>
          <div className={`cp-banner cp-banner-${banner.kind}`}>
            <span>{banner.text}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {banner.canPush && repoState?.hasRemote && (
                <button
                  type="button"
                  className="cp-btn cp-btn-sm cp-btn-primary"
                  disabled={pushing || busy || committing}
                  onClick={() => handlePush()}
                >
                  <ArrowUpFromLine size={12} />
                  <span>{pushing ? '推送中...' : '立即 Push'}</span>
                </button>
              )}
              <button
                type="button"
                className="cp-btn cp-btn-sm"
                onClick={() => setBanner(null)}
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      <main
        ref={mainRef}
        className="cp-main"
        style={{ ['--cp-sidebar-width' as string]: `${sidebarWidth}px` }}
      >
        <FileTreePane
          repoState={repoState}
          projects={projects}
          selectedFile={selectedFile}
          busy={busy || committing}
          pickingDir={pickingDir}
          onSelectProject={handleSelectProject}
          onPickDirectory={handlePickDirectory}
          onSelectFile={handleSelectFile}
          onStageFiles={handleStageFiles}
          onUnstageFiles={handleUnstageFiles}
          onStageAll={handleStageAll}
          onUnstageAll={handleUnstageAll}
          onDiscardFile={handleDiscardFile}
        />

        <div
          className="cp-splitter-v"
          data-dragging={draggingSplit === 'vertical' ? 'true' : 'false'}
          onPointerDown={startVerticalResize}
          title="拖动调整左侧栏宽度"
        />

        <div
          ref={workspaceRef}
          className="cp-workspace"
          style={{ ['--cp-editor-height' as string]: `${editorHeight}px` }}
        >
          <DiffViewer
            repoState={repoState}
            selectedFile={selectedFile}
            diffText={diffText}
            loadingDiff={loadingDiff}
            busy={busy || committing}
            onStageFiles={handleStageFiles}
            onUnstageFiles={handleUnstageFiles}
          />

          <div
            className="cp-splitter-h"
            data-dragging={draggingSplit === 'horizontal' ? 'true' : 'false'}
            onPointerDown={startHorizontalResize}
            title="拖动调整 Diff 与提交编辑区高度"
          />

          <CommitEditor
            key={repoState?.repoRoot || 'no-repo'}
            repoState={repoState}
            message={commitMessage}
            onChangeMessage={setCommitMessage}
            scope={scope}
            onChangeScope={setScope}
            generating={generating}
            committing={committing}
            lastEngineInfo={lastEngineInfo}
            history={repoHistory}
            onGenerate={() => handleGenerate()}
            onCommit={handleCommit}
            onStageAllAndGenerate={handleStageAllAndGenerate}
          />
        </div>
      </main>

      {settingsOpen && (
        <SettingsModal
          config={config}
          presets={presets}
          availability={availability}
          updateInfo={updateInfo}
          onClose={() => setSettingsOpen(false)}
          onSaveConfig={async (patch) => {
            const res = await callTool<{
              config: PluginConfig;
              engineAvailability: EngineAvailability;
            }>('app_save_config', patch as Record<string, unknown>);
            setConfig(res.config);
            setAvailability(res.engineAvailability);
          }}
          onCheckUpdate={async () => {
            const res = await callTool<{ updateInfo: UpdateInfo }>('app_check_update', {});
            setUpdateInfo(res.updateInfo);
            return res.updateInfo;
          }}
          onApplyUpdate={async () => {
            const res = await callTool<{ applied: boolean; updateInfo: UpdateInfo }>(
              'app_apply_update',
              {}
            );
            setUpdateInfo(res.updateInfo);
            return res;
          }}
          onOpenExternalLink={(url) => {
            if (app?.getHostCapabilities()?.openLinks) {
              app.openLink({ url }).catch(() => window.open(url, '_blank', 'noopener,noreferrer'));
            } else {
              window.open(url, '_blank', 'noopener,noreferrer');
            }
          }}
        />
      )}
    </div>
  );
}
