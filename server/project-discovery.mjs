import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lsRequest } from './ai-engine.mjs';
import { resolveRepoRoot } from './git-service.mjs';

export function parseUriToPath(uri) {
  if (!uri || typeof uri !== 'string') return null;
  const trimmed = uri.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('file://')) {
    try {
      return resolve(fileURLToPath(trimmed));
    } catch {
      return null;
    }
  }
  return resolve(trimmed);
}

export function resolveConfigDir({ configDir, homeDir } = {}) {
  if (configDir) return resolve(configDir);
  if (process.env.ANTIGRAVITY_CONFIG_DIR) return resolve(process.env.ANTIGRAVITY_CONFIG_DIR);
  const home = homeDir ? resolve(homeDir) : homedir();
  return join(home, '.gemini', 'config');
}

export function readAntigravityProjects({ configDir, homeDir } = {}) {
  const resolvedConfigDir = resolveConfigDir({ configDir, homeDir });
  const projectsDir = join(resolvedConfigDir, 'projects');
  if (!existsSync(projectsDir)) return [];

  let entries = [];
  try {
    entries = readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const projects = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const filePath = join(projectsDir, entry.name);
    let parsed;
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(filePath).mtimeMs || 0;
      parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    } catch {
      continue;
    }

    if (!parsed || typeof parsed !== 'object' || parsed.sidecar) continue;
    const resources = Array.isArray(parsed.projectResources?.resources)
      ? parsed.projectResources.resources
      : [];

    for (const res of resources) {
      const folderUri = res?.gitFolder?.folderUri || res?.folderUri;
      const folderPath = parseUriToPath(folderUri);
      if (!folderPath || !existsSync(folderPath)) continue;
      projects.push({
        projectId: typeof parsed.id === 'string' ? parsed.id : entry.name.replace(/\.json$/, ''),
        name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : basename(folderPath),
        path: folderPath,
        mtimeMs
      });
    }
  }

  return projects;
}

export async function getRecentProjectActivity({ lsRuntime, fetchImpl = fetch } = {}) {
  if (!lsRuntime?.lsAddress || !lsRuntime?.csrfToken) {
    return { activeProjectId: '', activityByProjectId: new Map() };
  }

  try {
    const data = await lsRequest(
      lsRuntime,
      'ListConversations',
      { pageSize: 25 },
      { fetchImpl, timeoutMs: 1500 }
    );
    const conversations = Array.isArray(data?.conversations) ? data.conversations : [];
    const activityByProjectId = new Map();
    let activeProjectId = '';

    conversations.forEach((conv, index) => {
      const pid = conv?.metadata?.projectId;
      if (!pid || pid === 'outside-of-project' || pid === 'default-cli-project') return;
      if (!activeProjectId) activeProjectId = pid;
      if (!activityByProjectId.has(pid)) {
        activityByProjectId.set(pid, {
          rank: index,
          updateTime: conv?.state?.updateTime || ''
        });
      }
    });

    return { activeProjectId, activityByProjectId };
  } catch {
    return { activeProjectId: '', activityByProjectId: new Map() };
  }
}

export async function discoverProjectsAndRepos({
  requestedRepoPath,
  rootPaths = [],
  cwd,
  recentRepos = [],
  lsRuntime = null,
  configDir,
  homeDir,
  fetchImpl = fetch,
  resolveRepoRootImpl = resolveRepoRoot
} = {}) {
  const [rawAntigravityProjects, activity] = await Promise.all([
    Promise.resolve(readAntigravityProjects({ configDir, homeDir })),
    getRecentProjectActivity({ lsRuntime, fetchImpl })
  ]);

  const normalizedRoots = rootPaths
    .filter((p) => typeof p === 'string' && p.trim() && existsSync(p))
    .map((p) => resolve(p));
  const rootSet = new Set(normalizedRoots);

  const envProjectId =
    process.env.ANTIGRAVITY_PROJECT_ID &&
    process.env.ANTIGRAVITY_PROJECT_ID !== 'outside-of-project'
      ? process.env.ANTIGRAVITY_PROJECT_ID
      : '';

  const candidates = [];

  if (requestedRepoPath && typeof requestedRepoPath === 'string' && requestedRepoPath.trim()) {
    const resolvedReq = resolve(requestedRepoPath.trim());
    if (existsSync(resolvedReq)) {
      candidates.push({
        path: resolvedReq,
        name: basename(resolvedReq),
        source: 'manual',
        isCurrent: false,
        activityRank: -2,
        mtimeMs: Date.now()
      });
    }
  }

  for (const rootPath of normalizedRoots) {
    candidates.push({
      path: rootPath,
      name: basename(rootPath),
      source: 'workspace',
      isCurrent: true,
      activityRank: -1,
      mtimeMs: Date.now()
    });
  }

  for (const proj of rawAntigravityProjects) {
    const act = activity.activityByProjectId.get(proj.projectId);
    const matchesCurrent =
      rootSet.has(proj.path) ||
      (envProjectId && proj.projectId === envProjectId) ||
      (!normalizedRoots.length && activity.activeProjectId && proj.projectId === activity.activeProjectId);

    candidates.push({
      path: proj.path,
      name: proj.name,
      projectId: proj.projectId,
      source: 'project',
      isCurrent: Boolean(matchesCurrent),
      activityRank: act ? act.rank : Number.MAX_SAFE_INTEGER,
      lastActiveAt: act?.updateTime || undefined,
      mtimeMs: proj.mtimeMs || 0
    });
  }

  for (const recent of recentRepos) {
    if (!recent || typeof recent !== 'string' || !existsSync(recent)) continue;
    const resolvedRecent = resolve(recent);
    candidates.push({
      path: resolvedRecent,
      name: basename(resolvedRecent),
      source: 'recent',
      isCurrent: rootSet.has(resolvedRecent),
      activityRank: Number.MAX_SAFE_INTEGER,
      mtimeMs: 0
    });
  }

  if (cwd && typeof cwd === 'string' && existsSync(cwd)) {
    const resolvedCwd = resolve(cwd);
    candidates.push({
      path: resolvedCwd,
      name: basename(resolvedCwd),
      source: 'workspace',
      isCurrent: rootSet.has(resolvedCwd),
      activityRank: Number.MAX_SAFE_INTEGER,
      mtimeMs: 0
    });
  }

  // Resolve unique candidate paths in parallel to minimize startup latency.
  const uniqueCandidatePaths = [...new Set(candidates.map((c) => c.path))];
  const resolvedRootEntries = await Promise.all(
    uniqueCandidatePaths.map(async (p) => [p, await resolveRepoRootImpl(p)])
  );
  const resolvedRootByPath = new Map(resolvedRootEntries);

  const byKey = new Map();
  for (const cand of candidates) {
    const repoRoot = resolvedRootByPath.get(cand.path) ?? null;
    const isGitRepo = Boolean(repoRoot);

    // Skip plain cwd fallback when it is not a Git repository (e.g. plugin install dir or "/").
    if (!isGitRepo && cand.source === 'workspace' && !rootSet.has(cand.path)) {
      continue;
    }

    const key = repoRoot || cand.path;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        path: cand.path,
        repoRoot,
        name: cand.name,
        projectId: cand.projectId,
        source: cand.source,
        isCurrent: cand.isCurrent,
        isGitRepo,
        lastActiveAt: cand.lastActiveAt,
        _activityRank: cand.activityRank,
        _mtimeMs: cand.mtimeMs
      });
      continue;
    }

    // Merge richer project metadata without losing workspace/current status.
    if (cand.source === 'project') {
      existing.name = cand.name;
      existing.projectId = existing.projectId || cand.projectId;
      if (existing.source !== 'workspace') {
        existing.source = 'project';
      }
    }
    if (cand.isCurrent) existing.isCurrent = true;
    if (cand.lastActiveAt && !existing.lastActiveAt) existing.lastActiveAt = cand.lastActiveAt;
    if (cand.activityRank < existing._activityRank) existing._activityRank = cand.activityRank;
    if (cand.mtimeMs > existing._mtimeMs) existing._mtimeMs = cand.mtimeMs;
  }

  const sourcePriority = { manual: 0, workspace: 1, project: 2, recent: 3 };
  const projects = [...byKey.values()]
    .sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (a.isGitRepo !== b.isGitRepo) return a.isGitRepo ? -1 : 1;
      if (a._activityRank !== b._activityRank) return a._activityRank - b._activityRank;
      const pa = sourcePriority[a.source] ?? 9;
      const pb = sourcePriority[b.source] ?? 9;
      if (pa !== pb) return pa - pb;
      return b._mtimeMs - a._mtimeMs;
    })
    .map(({ _activityRank, _mtimeMs, ...item }) => item);

  const repos = [];
  const seenRepos = new Set();
  for (const item of projects) {
    if (item.isGitRepo && item.repoRoot && !seenRepos.has(item.repoRoot)) {
      seenRepos.add(item.repoRoot);
      repos.push(item.repoRoot);
    }
  }

  let activeRepo = null;
  if (requestedRepoPath) {
    activeRepo = await resolveRepoRootImpl(requestedRepoPath);
  } else {
    const currentGitWorkspace = projects.find(
      (p) => p.isGitRepo && p.isCurrent && (p.source === 'workspace' || rootSet.has(p.path))
    );
    if (currentGitWorkspace?.repoRoot) {
      activeRepo = currentGitWorkspace.repoRoot;
    } else {
      for (const recent of recentRepos) {
        const recentRoot = await resolveRepoRootImpl(recent);
        if (recentRoot && seenRepos.has(recentRoot)) {
          activeRepo = recentRoot;
          break;
        }
      }
      if (!activeRepo) {
        activeRepo = repos[0] || null;
      }
    }
  }

  return { projects, repos, activeRepo };
}
