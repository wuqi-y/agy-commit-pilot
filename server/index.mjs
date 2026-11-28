import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  generateCommitMessage,
  resolveAgyBinary,
  resolveLsRuntime
} from './ai-engine.mjs';
import { pickDirectory } from './dir-picker.mjs';
import {
  collectGenerationDiff,
  commitChanges,
  discardFiles,
  getFileDiff,
  getRepoState,
  pushChanges,
  resolveRepoRoot,
  stageAll,
  stageFiles,
  unstageAll,
  unstageFiles
} from './git-service.mjs';
import { discoverProjectsAndRepos } from './project-discovery.mjs';
import {
  injectPreloadIntoHtml,
  loadBootstrapCache,
  loadHostTheme,
  saveBootstrapCache,
  saveHostTheme
} from './preload-cache.mjs';
import { PRESET_PROMPTS, PromptStore } from './prompt-store.mjs';
import { createUpdateCheckStore } from './update-notice.mjs';
import {
  applyGithubReleaseUpdate,
  checkGithubReleaseUpdate,
  checkLocalSourceUpdate,
  getPluginVersion
} from './updater.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..');
const APP_URI = 'ui://commit-pilot/app.html';
const APP_MIME_TYPE = 'text/html;profile=mcp-app';
const APP_ONLY_META = { ui: { visibility: ['app'] } };

function parseDataDirArg() {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--data-dir=')) {
      return arg.slice('--data-dir='.length);
    }
  }
  return undefined;
}

const store = new PromptStore(parseDataDirArg());
const updateCheckStore = createUpdateCheckStore(store.dataDir, { pluginRoot: PLUGIN_ROOT });
const INITIAL_CWD = process.cwd();
// Move cwd out of PLUGIN_ROOT so Windows does not hold a directory lock during self-updates.
try {
  mkdirSync(store.dataDir, { recursive: true });
  process.chdir(store.dataDir);
} catch {
  // Ignore chdir failures.
}
const pluginVersion = getPluginVersion(PLUGIN_ROOT);

const server = new McpServer({
  name: 'agy-commit-pilot',
  version: pluginVersion
});

function okResult(textSummary, structuredContent) {
  return {
    content: [{ type: 'text', text: textSummary }],
    structuredContent
  };
}

function errResult(error) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
    structuredContent: { error: message }
  };
}

async function getClientRootPaths() {
  try {
    const caps = server.server.getClientCapabilities?.();
    if (!caps?.roots) {
      return [];
    }
    const res = await Promise.race([
      server.server.listRoots(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('listRoots timeout')), 350))
    ]);
    const roots = Array.isArray(res?.roots) ? res.roots : [];
    const paths = [];
    for (const r of roots) {
      if (typeof r?.uri === 'string' && r.uri.startsWith('file://')) {
        paths.push(fileURLToPath(r.uri));
      }
    }
    return paths;
  } catch {
    return [];
  }
}

let cachedHtmlPath = '';
let cachedHtmlMtime = 0;
let cachedHtmlText = '';

function getRawAppHtml() {
  const htmlPath = process.env.COMMIT_PILOT_APP_HTML || join(PLUGIN_ROOT, 'dist', 'app.html');
  if (!existsSync(htmlPath)) {
    throw new Error(`UI bundle not found at ${htmlPath}. Run npm run build first.`);
  }
  const mtimeMs = statSync(htmlPath).mtimeMs || 0;
  if (cachedHtmlText && cachedHtmlPath === htmlPath && cachedHtmlMtime === mtimeMs) {
    return cachedHtmlText;
  }
  cachedHtmlPath = htmlPath;
  cachedHtmlMtime = mtimeMs;
  cachedHtmlText = readFileSync(htmlPath, 'utf8');
  return cachedHtmlText;
}

const WARM_CACHE_TTL_MS = 60_000;
let warmBootstrapCache = null;
let inflightWarmBootstrap = null;
let diskBootstrapCacheLoaded = false;
let diskBootstrapCache = null;

function getDiskBootstrapCache() {
  if (!diskBootstrapCacheLoaded) {
    diskBootstrapCacheLoaded = true;
    diskBootstrapCache = loadBootstrapCache(store.dataDir);
  }
  return diskBootstrapCache;
}

function getInlineBootstrapPayload() {
  if (warmBootstrapCache?.payload) {
    return {
      ...warmBootstrapCache.payload,
      config: store.getConfig(),
      preloaded: true,
      preloadedAgeMs: Date.now() - warmBootstrapCache.at
    };
  }
  const disk = getDiskBootstrapCache();
  if (disk) {
    return {
      ...disk,
      config: store.getConfig(),
      preloaded: true,
      preloadedAgeMs: Math.max(2000, Date.now() - (disk.savedAt || 0)),
      fromDiskCache: true
    };
  }
  return null;
}

function getPreloadedAppHtml() {
  const rawHtml = getRawAppHtml();
  const hostTheme = loadHostTheme(store.dataDir);
  const bootstrapPayload = getInlineBootstrapPayload();
  return injectPreloadIntoHtml(rawHtml, { hostTheme, bootstrapPayload });
}

function patchWarmCache(patch) {
  if (!warmBootstrapCache?.payload) return;
  warmBootstrapCache = {
    payload: {
      ...warmBootstrapCache.payload,
      ...patch
    },
    at: Date.now()
  };
}

let cachedUpdateInfo = null;
let cachedUpdateAt = 0;
let cachedGithubUpdate = null;
let cachedGithubCheckedAt = 0;
let inflightGithubCheck = null;

function getCachedUpdateInfo() {
  if (cachedGithubUpdate && Date.now() - cachedGithubCheckedAt < 10 * 60_000) {
    return cachedGithubUpdate;
  }
  if (cachedUpdateInfo && Date.now() - cachedUpdateAt < 30_000) {
    return cachedUpdateInfo;
  }
  cachedUpdateInfo = checkLocalSourceUpdate(PLUGIN_ROOT);
  cachedUpdateAt = Date.now();
  return cachedUpdateInfo;
}

function refreshGithubUpdateInBackground() {
  if (inflightGithubCheck) return inflightGithubCheck;
  if (cachedGithubUpdate && Date.now() - cachedGithubCheckedAt < 10 * 60_000) {
    return Promise.resolve(cachedGithubUpdate);
  }
  inflightGithubCheck = checkGithubReleaseUpdate(PLUGIN_ROOT)
    .then((info) => {
      cachedGithubUpdate = info;
      cachedGithubCheckedAt = Date.now();
      updateCheckStore.recordResult(info);
      patchWarmCache({ updateInfo: info });
      return info;
    })
    .catch(() => null)
    .finally(() => {
      inflightGithubCheck = null;
    });
  return inflightGithubCheck;
}

function getEngineAvailability() {
  const lsRuntime = resolveLsRuntime(store.dataDir);
  const agyBin = resolveAgyBinary();
  return {
    appLsAvailable: Boolean(lsRuntime),
    appLsSource: lsRuntime?.source || null,
    agyCliAvailable: Boolean(agyBin),
    agyBinPath: agyBin || null
  };
}

async function discoverWorkspaceContext(requestedRepoPath) {
  const config = store.getConfig();
  const rootPaths = await getClientRootPaths();
  const lsRuntime = resolveLsRuntime(store.dataDir);
  return discoverProjectsAndRepos({
    requestedRepoPath,
    rootPaths,
    cwd: INITIAL_CWD,
    recentRepos: config.recentRepos || [],
    lsRuntime
  });
}

async function buildBootstrapPayload(requestedRepoPath) {
  const [{ projects, repos, activeRepo: discoveredActive }, requestedResolved] = await Promise.all([
    discoverWorkspaceContext(requestedRepoPath),
    requestedRepoPath ? resolveRepoRoot(requestedRepoPath) : Promise.resolve(null)
  ]);
  const activeRepo = requestedRepoPath ? requestedResolved || repos[0] || null : discoveredActive;

  let repoState = null;
  let repoError = null;
  if (requestedRepoPath && !requestedResolved) {
    repoError = `所选目录不是 Git 仓库（未找到 .git）：${requestedRepoPath}`;
  }
  if (activeRepo) {
    try {
      repoState = await getRepoState(activeRepo);
      store.rememberRepo(activeRepo);
    } catch (err) {
      repoError = err.message;
    }
  }

  const payload = {
    version: pluginVersion,
    config: store.getConfig(),
    presets: PRESET_PROMPTS,
    projects,
    repos,
    activeRepo,
    repoState,
    repoError,
    engineAvailability: getEngineAvailability(),
    updateInfo: getCachedUpdateInfo()
  };

  if (!requestedRepoPath) {
    warmBootstrapCache = { payload, at: Date.now() };
    diskBootstrapCacheLoaded = true;
    diskBootstrapCache = saveBootstrapCache(store.dataDir, payload);
  }
  return payload;
}

function ensureBackgroundWarmRefresh() {
  if (!inflightWarmBootstrap) {
    inflightWarmBootstrap = buildBootstrapPayload(undefined)
      .catch(() => null)
      .finally(() => {
        inflightWarmBootstrap = null;
      });
  }
  return inflightWarmBootstrap;
}

async function getBootstrapPayloadFast(requestedRepoPath) {
  if (requestedRepoPath) {
    return buildBootstrapPayload(requestedRepoPath);
  }
  if (warmBootstrapCache) {
    const ageMs = Date.now() - warmBootstrapCache.at;
    if (ageMs >= WARM_CACHE_TTL_MS) {
      ensureBackgroundWarmRefresh();
    }
    return {
      ...warmBootstrapCache.payload,
      config: store.getConfig(),
      preloaded: true,
      preloadedAgeMs: ageMs
    };
  }
  const disk = getDiskBootstrapCache();
  if (disk) {
    ensureBackgroundWarmRefresh();
    return {
      ...disk,
      config: store.getConfig(),
      preloaded: true,
      preloadedAgeMs: Math.max(2000, Date.now() - (disk.savedAt || 0)),
      fromDiskCache: true
    };
  }
  return ensureBackgroundWarmRefresh();
}

function triggerPreload() {
  try {
    getRawAppHtml();
  } catch {
    // Ignore missing bundle during non-built test environments.
  }
  getDiskBootstrapCache();
  loadHostTheme(store.dataDir);
  getEngineAvailability();
  getCachedUpdateInfo();
  refreshGithubUpdateInBackground();
  ensureBackgroundWarmRefresh();
}

server.registerResource(
  'Commit Pilot UI',
  APP_URI,
  {
    description: 'Commit Pilot interactive visual Git staging, diff preview, and AI commit generator UI.',
    mimeType: APP_MIME_TYPE,
    _meta: { ui: { prefersBorder: false } }
  },
  async () => {
    const html = getPreloadedAppHtml();
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME_TYPE,
          text: html,
          _meta: { ui: { prefersBorder: false } }
        }
      ]
    };
  }
);

server.registerTool(
  'open_commit_pilot',
  {
    title: 'Commit Pilot',
    description:
      'Open Commit Pilot to visually stage files (git add), preview diffs, configure prompts, generate standard Commit Messages with Antigravity App or agy ACP, copy, or commit.',
    inputSchema: {
      repoPath: z.string().optional().describe('Optional local Git repository path to inspect.')
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Commit Pilot' },
          { type: 'global', title: 'Commit Pilot' }
        ]
      }
    }
  },
  async ({ repoPath } = {}) => {
    try {
      const payload = await getBootstrapPayloadFast(repoPath);
      const summary = payload.repoState
        ? `Commit Pilot 已打开：${payload.repoState.repoRoot} (${payload.repoState.branch})，已暂存 ${payload.repoState.staged.length} 个文件，未暂存 ${payload.repoState.unstaged.length} 个文件。`
        : 'Commit Pilot 已打开，请在面板中选择或输入本地 Git 仓库路径。';
      return okResult(summary, payload);
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_bootstrap',
  {
    title: 'Bootstrap Commit Pilot',
    description: 'Initialize Commit Pilot UI state.',
    inputSchema: {
      repoPath: z.string().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ repoPath } = {}) => {
    try {
      const payload = await getBootstrapPayloadFast(repoPath);
      return okResult('ok', payload);
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_get_repo_state',
  {
    title: 'Get Git Repo State',
    description: 'Inspect git status, branches, and file stats.',
    inputSchema: {
      repoPath: z.string()
    },
    _meta: APP_ONLY_META
  },
  async ({ repoPath }) => {
    try {
      const state = await getRepoState(repoPath);
      const config = store.rememberRepo(state.repoRoot);
      const { projects, repos } = await discoverWorkspaceContext();
      const engineAvailability = getEngineAvailability();
      patchWarmCache({
        activeRepo: state.repoRoot,
        repoState: state,
        config,
        projects,
        repos,
        engineAvailability
      });
      if (warmBootstrapCache?.payload) {
        diskBootstrapCache = saveBootstrapCache(store.dataDir, warmBootstrapCache.payload);
        diskBootstrapCacheLoaded = true;
      }
      return okResult('ok', {
        repoState: state,
        recentRepos: config.recentRepos,
        projects,
        repos,
        engineAvailability
      });
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_list_projects',
  {
    title: 'List Antigravity Projects and Repos',
    description: 'Discover current Antigravity projects, active workspace roots, and recent Git repositories.',
    inputSchema: {},
    _meta: APP_ONLY_META
  },
  async () => {
    try {
      const { projects, repos } = await discoverWorkspaceContext();
      return okResult('ok', { projects, repos });
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_pick_directory',
  {
    title: 'Pick Local Directory',
    description: 'Open native OS directory picker dialog to select a local Git repository folder.',
    inputSchema: {
      defaultPath: z.string().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ defaultPath } = {}) => {
    try {
      const picked = await pickDirectory({ defaultPath });
      if (picked.cancelled || !picked.path) {
        return okResult('cancelled', { cancelled: true, path: null });
      }
      const repoRoot = await resolveRepoRoot(picked.path);
      if (!repoRoot) {
        return okResult('not-git', {
          cancelled: false,
          path: picked.path,
          repoRoot: null,
          isGitRepo: false
        });
      }
      const repoState = await getRepoState(repoRoot);
      const config = store.rememberRepo(repoRoot);
      const { projects, repos } = await discoverWorkspaceContext();
      const engineAvailability = getEngineAvailability();
      patchWarmCache({
        activeRepo: repoRoot,
        repoState,
        config,
        projects,
        repos,
        engineAvailability
      });
      if (warmBootstrapCache?.payload) {
        diskBootstrapCache = saveBootstrapCache(store.dataDir, warmBootstrapCache.payload);
        diskBootstrapCacheLoaded = true;
      }
      return okResult('ok', {
        cancelled: false,
        path: picked.path,
        repoRoot,
        isGitRepo: true,
        repoState,
        recentRepos: config.recentRepos,
        projects,
        repos,
        engineAvailability
      });
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_get_file_diff',
  {
    title: 'Get File Diff',
    description: 'Get unified diff for a specific file.',
    inputSchema: {
      repoPath: z.string(),
      filePath: z.string(),
      scope: z.enum(['staged', 'unstaged', 'untracked']).default('unstaged')
    },
    _meta: APP_ONLY_META
  },
  async ({ repoPath, filePath, scope }) => {
    try {
      const diff = await getFileDiff(repoPath, { filePath, scope });
      return okResult('ok', diff);
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_git_stage',
  {
    title: 'Stage Files',
    description: 'Run git add for selected files or all changes.',
    inputSchema: {
      repoPath: z.string(),
      paths: z.array(z.string()).optional(),
      all: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ repoPath, paths = [], all = false }) => {
    try {
      const repoState = all ? await stageAll(repoPath) : await stageFiles(repoPath, paths);
      return okResult('ok', { repoState });
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_git_unstage',
  {
    title: 'Unstage Files',
    description: 'Unstage selected files or all staged changes.',
    inputSchema: {
      repoPath: z.string(),
      paths: z.array(z.string()).optional(),
      all: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ repoPath, paths = [], all = false }) => {
    try {
      const repoState = all ? await unstageAll(repoPath) : await unstageFiles(repoPath, paths);
      return okResult('ok', { repoState });
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_git_discard',
  {
    title: 'Discard Worktree Changes',
    description: 'Discard unstaged or untracked file changes.',
    inputSchema: {
      repoPath: z.string(),
      paths: z.array(z.string()),
      untracked: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ repoPath, paths, untracked = false }) => {
    try {
      const repoState = await discardFiles(repoPath, paths, { untracked });
      return okResult('ok', { repoState });
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_generate_commit',
  {
    title: 'Generate Commit Message',
    description: 'Generate a standard commit message from diff without committing.',
    inputSchema: {
      repoPath: z.string(),
      scope: z.enum(['auto', 'staged', 'all']).default('auto'),
      engineMode: z.enum(['auto', 'app-ls', 'cli-acp']).optional(),
      model: z.enum(['flash', 'pro', 'flash_lite']).optional(),
      presetId: z.string().optional(),
      customPrompt: z.string().optional(),
      includeRecentCommits: z.boolean().optional(),
      excludeLockfiles: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async (args) => {
    try {
      const saved = store.getConfig();
      const effectiveConfig = {
        ...saved,
        ...(args.engineMode ? { engineMode: args.engineMode } : {}),
        ...(args.model ? { model: args.model } : {}),
        ...(args.presetId ? { activePresetId: args.presetId } : {}),
        ...(typeof args.customPrompt === 'string' ? { customPrompt: args.customPrompt } : {}),
        ...(typeof args.includeRecentCommits === 'boolean' ? { includeRecentCommits: args.includeRecentCommits } : {}),
        ...(typeof args.excludeLockfiles === 'boolean' ? { excludeLockfiles: args.excludeLockfiles } : {})
      };

      const diffContext = await collectGenerationDiff(args.repoPath, {
        scope: args.scope,
        excludeLockfiles: effectiveConfig.excludeLockfiles,
        maxDiffChars: effectiveConfig.maxDiffChars
      });

      const template = store.resolvePromptTemplate(effectiveConfig);
      const renderedPrompt = store.renderPrompt(template, {
        branch: diffContext.branch,
        stat: diffContext.stat,
        files: diffContext.files.join('\n'),
        recentCommits: effectiveConfig.includeRecentCommits
          ? diffContext.recentCommits.join('\n')
          : '(已关闭近期提交参考)',
        language: effectiveConfig.language,
        diff: diffContext.diff
      });

      const generated = await generateCommitMessage({
        prompt: renderedPrompt,
        cwd: diffContext.repoRoot,
        engineMode: effectiveConfig.engineMode,
        model: effectiveConfig.model,
        dataDir: store.dataDir
      });

      const historyEntry = store.appendHistory({
        repoPath: diffContext.repoRoot,
        branch: diffContext.branch,
        engine: generated.engineInfo.engine,
        engineLabel: generated.engineInfo.engineLabel,
        model: generated.engineInfo.model,
        message: generated.message
      });

      const latestConfig = store.getConfig();
      patchWarmCache({ config: latestConfig });
      return okResult(generated.message, {
        message: generated.message,
        engineInfo: {
          ...generated.engineInfo,
          effectiveScope: diffContext.effectiveScope,
          diffTruncated: diffContext.truncated,
          analyzedFiles: diffContext.files.length
        },
        historyEntry,
        history: latestConfig.history
      });
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_git_commit',
  {
    title: 'Commit Staged Changes',
    description: 'Execute git commit with user-confirmed commit message.',
    inputSchema: {
      repoPath: z.string(),
      message: z.string(),
      amend: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ repoPath, message, amend = false }) => {
    try {
      const committed = await commitChanges(repoPath, { message, amend });
      patchWarmCache({ repoState: committed.state });
      return okResult(`已提交 ${committed.sha}: ${committed.subject}`, committed);
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_git_push',
  {
    title: 'Push Commits to Remote',
    description: 'Push committed local branch changes to the configured Git remote repository.',
    inputSchema: {
      repoPath: z.string(),
      setUpstream: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ repoPath, setUpstream = true }) => {
    try {
      const pushed = await pushChanges(repoPath, { setUpstream });
      patchWarmCache({ repoState: pushed.state });
      return okResult(`已推送 ${pushed.branch} -> ${pushed.upstream}`, pushed);
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_save_config',
  {
    title: 'Save Config',
    description: 'Persist Commit Pilot settings and custom prompt.',
    inputSchema: {
      engineMode: z.enum(['auto', 'app-ls', 'cli-acp']).optional(),
      model: z.enum(['flash', 'pro', 'flash_lite']).optional(),
      language: z.enum(['zh-CN', 'en']).optional(),
      activePresetId: z.string().optional(),
      customPrompt: z.string().optional(),
      includeRecentCommits: z.boolean().optional(),
      excludeLockfiles: z.boolean().optional(),
      maxDiffChars: z.number().optional()
    },
    _meta: APP_ONLY_META
  },
  async (patch) => {
    try {
      const config = store.saveConfig(patch);
      return okResult('ok', {
        config,
        engineAvailability: getEngineAvailability()
      });
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_save_host_theme',
  {
    title: 'Save Host Theme Snapshot',
    description: 'Persist Antigravity host theme mode and CSS tokens for zero-flash preload.',
    inputSchema: {
      theme: z.enum(['light', 'dark']).optional(),
      variables: z.record(z.string(), z.string()).optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ theme, variables } = {}) => {
    try {
      saveHostTheme(store.dataDir, { theme, variables, source: 'mcp-app' });
      return okResult('ok', { saved: true });
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_check_update',
  {
    title: 'Check Plugin Update',
    description: 'Check GitHub Releases (and local source if installed from local repo) for newer plugin versions.',
    inputSchema: {},
    _meta: APP_ONLY_META
  },
  async () => {
    try {
      const updateInfo = await checkGithubReleaseUpdate(PLUGIN_ROOT);
      cachedGithubUpdate = updateInfo;
      cachedGithubCheckedAt = Date.now();
      updateCheckStore.recordResult(updateInfo);
      patchWarmCache({ updateInfo });
      return okResult('ok', { updateInfo });
    } catch (err) {
      return errResult(err);
    }
  }
);

server.registerTool(
  'app_apply_update',
  {
    title: 'Apply Plugin Update',
    description: 'Download and atomically apply the latest GitHub Release (or local source build).',
    inputSchema: {},
    _meta: APP_ONLY_META
  },
  async () => {
    try {
      const result = await applyGithubReleaseUpdate(PLUGIN_ROOT, { dataDir: store.dataDir });
      cachedGithubUpdate = result.updateInfo;
      cachedGithubCheckedAt = Date.now();
      cachedUpdateInfo = result.updateInfo;
      cachedUpdateAt = Date.now();
      updateCheckStore.recordResult(result.updateInfo);
      patchWarmCache({ updateInfo: result.updateInfo });

      if (result.applied) {
        // Delay MCP server refresh slightly so the RPC response returns cleanly to the UI first.
        const lsRuntime = resolveLsRuntime(store.dataDir);
        if (lsRuntime?.lsAddress && lsRuntime?.csrfToken) {
          setTimeout(() => {
            fetch(`http://${lsRuntime.lsAddress}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-codeium-csrf-token': lsRuntime.csrfToken
              },
              body: JSON.stringify({ serverName: 'agy-commit-pilot_commit-pilot' }),
              signal: AbortSignal.timeout(4000)
            }).catch(() => {});
          }, 350).unref?.();
        }
      }

      return okResult('ok', result);
    } catch (err) {
      return errResult(err);
    }
  }
);

server.server.oninitialized = () => {
  triggerPreload();
};

const transport = new StdioServerTransport();
await server.connect(transport);
triggerPreload();
