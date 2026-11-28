export interface GitFileItem {
  path: string;
  origPath?: string | null;
  status: string;
  scope: 'staged' | 'unstaged' | 'untracked';
  insertions: number;
  deletions: number;
  binary: boolean;
}

export interface RepoState {
  repoRoot: string;
  branch: string;
  ahead: number;
  behind: number;
  remotes?: string[];
  hasRemote?: boolean;
  upstream?: string;
  hasUpstream?: boolean;
  hasHead: boolean;
  headSha: string;
  headSubject: string;
  recentCommits: string[];
  staged: GitFileItem[];
  unstaged: GitFileItem[];
  untracked: GitFileItem[];
}

export interface PresetPrompt {
  id: string;
  name: string;
  description: string;
  language: string;
  template: string;
}

export interface HistoryRecord {
  id: string;
  repoPath: string;
  branch: string;
  engine: string;
  engineLabel: string;
  model: string;
  message: string;
  createdAt: string;
}

export interface PluginConfig {
  engineMode: 'auto' | 'app-ls' | 'cli-acp';
  model: 'flash' | 'pro' | 'flash_lite';
  language: 'zh-CN' | 'en';
  activePresetId: string;
  customPrompt: string;
  includeRecentCommits: boolean;
  excludeLockfiles: boolean;
  maxDiffChars: number;
  recentRepos: string[];
  history: HistoryRecord[];
}

export interface EngineAvailability {
  appLsAvailable: boolean;
  appLsSource: string | null;
  agyCliAvailable: boolean;
  agyBinPath: string | null;
}

export interface EngineInfo {
  engine: 'app-ls' | 'cli-acp';
  engineLabel: string;
  protocol: string;
  credentialSource?: string;
  model: string;
  durationMs: number;
  fallbackFrom?: string;
  fallbackReason?: string;
  effectiveScope?: 'staged' | 'all';
  diffTruncated?: boolean;
  analyzedFiles?: number;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion?: string | null;
  sourceVersion: string | null;
  repository?: string;
  channel?: 'github-release' | 'local-source';
  mode: string;
  sourceRoot: string;
  releaseTag?: string;
  releaseName?: string;
  releaseNotes?: string;
  releaseUrl?: string;
  publishedAt?: string;
  assetName?: string;
  assetSize?: number;
  hasUpdate: boolean;
  canAutoApply?: boolean;
  checkedAt?: string;
  error?: string;
  reason: string;
}

export interface ProjectItem {
  path: string;
  repoRoot: string | null;
  name: string;
  projectId?: string;
  source: 'workspace' | 'project' | 'recent' | 'manual';
  isCurrent: boolean;
  isGitRepo: boolean;
  lastActiveAt?: string;
}

export interface BootstrapPayload {
  version: string;
  config: PluginConfig;
  presets: PresetPrompt[];
  projects?: ProjectItem[];
  repos: string[];
  activeRepo: string | null;
  repoState: RepoState | null;
  repoError: string | null;
  engineAvailability: EngineAvailability;
  updateInfo: UpdateInfo;
  preloaded?: boolean;
  preloadedAgeMs?: number;
  fromDiskCache?: boolean;
}

declare global {
  interface Window {
    __CP_INITIAL_BOOTSTRAP__?: BootstrapPayload;
  }
}
