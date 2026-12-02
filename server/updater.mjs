import { execFile } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { replaceDirectorySafely, sha256Bytes } from './fs-swap.mjs';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = resolve(__dirname, '..');
export const DEFAULT_GITHUB_REPO = 'wuqi-y/agy-commit-pilot';

const apiEtagCache = new Map();
let apiRateLimitUntilMs = 0;

export function clearGithubReleaseCache() {
  apiEtagCache.clear();
  apiRateLimitUntilMs = 0;
}

function getHeader(res, name) {
  const headers = res?.headers;
  if (!headers) return '';
  if (typeof headers.get === 'function') {
    return headers.get(name) || '';
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '');
    }
  }
  return '';
}

function resolveGithubToken(tokenOverride) {
  const candidates = [
    tokenOverride,
    process.env.COMMIT_PILOT_GITHUB_TOKEN,
    process.env.GITHUB_TOKEN,
    process.env.GH_TOKEN
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return '';
}

function isRateLimitResponse(status, detail, res) {
  if (status === 429) return true;
  if (status !== 403) return false;
  return /rate limit/i.test(String(detail || '')) || getHeader(res, 'x-ratelimit-remaining') === '0';
}

function computeRateLimitCooldownMs(res) {
  const resetRaw = getHeader(res, 'x-ratelimit-reset');
  const resetSec = Number(resetRaw);
  if (Number.isFinite(resetSec) && resetSec > 0) {
    const delta = resetSec * 1000 - Date.now();
    if (delta > 0) {
      return Math.min(Math.max(delta, 60_000), 60 * 60_000);
    }
  }
  return 15 * 60_000;
}

function formatGithubApiError(status, detail, res, { fallbackFailed = false } = {}) {
  if (isRateLimitResponse(status, detail, res)) {
    return `GitHub API 请求频率受限（HTTP ${status}）${fallbackFailed ? '，且网页回退通道不可用' : ''}，请切换代理节点、稍后重试或前往 Releases 手动下载`;
  }
  return `GitHub API HTTP ${status}${detail ? `: ${detail.slice(0, 120)}` : ''}`;
}

export { sha256Bytes };

export function readInstalledManifest(pluginRoot = PLUGIN_ROOT) {
  const manifestPath = join(pluginRoot, '.install-manifest.json');
  if (!existsSync(manifestPath)) return null;
  try {
    return JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  }
}

export function getPackageJson(pluginRoot = PLUGIN_ROOT) {
  try {
    return JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf8'));
  } catch {
    return {};
  }
}

export function getPluginVersion(pluginRoot = PLUGIN_ROOT) {
  return getPackageJson(pluginRoot).version || '0.0.0';
}

export function parseGithubRepo(pluginRoot = PLUGIN_ROOT, repoOverride) {
  if (repoOverride && typeof repoOverride === 'string') {
    const cleaned = repoOverride.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '');
    if (/^[^/\s]+\/[^/\s]+$/.test(cleaned)) return cleaned;
  }
  if (process.env.COMMIT_PILOT_UPDATE_REPO) {
    const cleaned = process.env.COMMIT_PILOT_UPDATE_REPO.trim().replace(/\.git$/i, '');
    if (/^[^/\s]+\/[^/\s]+$/.test(cleaned)) return cleaned;
  }
  const pkg = getPackageJson(pluginRoot);
  const rawRepo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url || '';
  const m = String(rawRepo).match(/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i);
  if (m) return m[1];
  if (/^[^/\s]+\/[^/\s]+$/.test(String(rawRepo).trim())) {
    return String(rawRepo).trim();
  }
  return DEFAULT_GITHUB_REPO;
}

export function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

export function detectInstallMode(pluginRoot = PLUGIN_ROOT) {
  const manifest = readInstalledManifest(pluginRoot);
  let isSymlink = false;
  try {
    isSymlink = lstatSync(pluginRoot).isSymbolicLink();
  } catch {
    isSymlink = false;
  }

  let sourceRoot = manifest?.sourceRoot || '';
  if (!sourceRoot && isSymlink) {
    try {
      sourceRoot = realpathSync(pluginRoot);
    } catch {
      sourceRoot = '';
    }
  }

  let runningFromSource = false;
  if (sourceRoot && existsSync(sourceRoot)) {
    try {
      runningFromSource = resolve(realpathSync(pluginRoot)) === resolve(realpathSync(sourceRoot));
    } catch {
      runningFromSource = false;
    }
  } else if (existsSync(join(pluginRoot, 'ui', 'src'))) {
    runningFromSource = true;
    sourceRoot = pluginRoot;
  }

  const mode = runningFromSource
    ? isSymlink
      ? 'link'
      : 'source'
    : manifest?.mode || 'copy';

  return { mode, isSymlink, runningFromSource, sourceRoot: sourceRoot || pluginRoot, manifest };
}

export function checkLocalSourceUpdate(pluginRoot = PLUGIN_ROOT) {
  const currentVersion = getPluginVersion(pluginRoot);
  const repository = parseGithubRepo(pluginRoot);
  const { mode, runningFromSource, sourceRoot, manifest } = detectInstallMode(pluginRoot);

  if (runningFromSource) {
    return {
      currentVersion,
      latestVersion: currentVersion,
      sourceVersion: currentVersion,
      repository,
      channel: 'github-release',
      mode,
      sourceRoot,
      hasUpdate: false,
      canAutoApply: false,
      reason: mode === 'link' ? '当前为开发软链模式，源码修改已直接生效' : '当前直接从源码目录运行'
    };
  }

  if (!sourceRoot || !existsSync(join(sourceRoot, 'package.json'))) {
    return {
      currentVersion,
      latestVersion: null,
      sourceVersion: null,
      repository,
      channel: 'github-release',
      mode,
      sourceRoot: '',
      hasUpdate: false,
      canAutoApply: false,
      reason: '当前已是最新版本（通过 GitHub Release 检查更新）'
    };
  }

  const sourceVersion = getPluginVersion(sourceRoot);
  const versionNewer = compareSemver(sourceVersion, currentVersion) > 0;
  let filesChanged = false;
  if (!versionNewer && Array.isArray(manifest?.files)) {
    for (const item of manifest.files) {
      const srcFile = join(sourceRoot, item.path);
      if (!existsSync(srcFile)) {
        filesChanged = true;
        break;
      }
      const srcHash = sha256Bytes(readFileSync(srcFile));
      if (srcHash !== item.sha256) {
        filesChanged = true;
        break;
      }
    }
  }

  const hasLocalUpdate = versionNewer || filesChanged;
  return {
    currentVersion,
    latestVersion: hasLocalUpdate ? sourceVersion : currentVersion,
    sourceVersion,
    repository,
    channel: hasLocalUpdate ? 'local-source' : 'github-release',
    mode,
    sourceRoot,
    hasUpdate: hasLocalUpdate,
    canAutoApply: hasLocalUpdate,
    reason: versionNewer
      ? `发现本地源码新版本 v${sourceVersion}`
      : filesChanged
        ? '检测到本地源码目录有未同步的新构建改动'
        : '当前已是最新版本'
  };
}

function buildReleaseUpdateInfo({
  localInfo,
  repository,
  checkedAt,
  releaseTag,
  releaseName,
  releaseNotes,
  releaseUrl,
  publishedAt,
  bundleAsset,
  shaAsset
}) {
  const currentVersion = localInfo.currentVersion;
  const latestVersion = releaseTag.replace(/^v/i, '') || currentVersion;
  const remoteNewer = compareSemver(latestVersion, currentVersion) > 0;
  const isReadonlyMode = localInfo.mode === 'link' || localInfo.mode === 'source';

  if (!remoteNewer && localInfo.hasUpdate) {
    return {
      ...localInfo,
      releaseTag,
      releaseUrl: releaseUrl || `https://github.com/${repository}/releases`,
      checkedAt
    };
  }

  let reason = `当前 v${currentVersion} 已是最新正式版`;
  if (remoteNewer) {
    if (isReadonlyMode) {
      reason = `发现 GitHub 新版本 ${releaseTag}（当前为 ${localInfo.mode} 开发模式，请手动拉取更新）`;
    } else if (!bundleAsset?.browser_download_url) {
      reason = `发现 GitHub 新版本 ${releaseTag}，但该 Release 缺少预构建 .tar.gz 资源包`;
    } else {
      reason = `发现 GitHub 新版本 ${releaseTag}，支持一键在线更新`;
    }
  }

  return {
    ...localInfo,
    repository,
    channel: 'github-release',
    latestVersion,
    releaseTag,
    releaseName: releaseName || releaseTag,
    releaseNotes: typeof releaseNotes === 'string' ? releaseNotes.trim().slice(0, 1200) : '',
    releaseUrl: releaseUrl || `https://github.com/${repository}/releases`,
    publishedAt: publishedAt || '',
    assetName: bundleAsset?.name || '',
    assetUrl: bundleAsset?.browser_download_url || '',
    assetSize: typeof bundleAsset?.size === 'number' ? bundleAsset.size : 0,
    sha256Url: shaAsset?.browser_download_url || '',
    hasUpdate: remoteNewer,
    canAutoApply: Boolean(remoteNewer && !isReadonlyMode && bundleAsset?.browser_download_url),
    checkedAt,
    reason
  };
}

async function probeReleaseAsset(fetchImpl, url, userAgent) {
  try {
    const res = await fetchImpl(url, {
      method: 'HEAD',
      headers: { 'User-Agent': userAgent },
      redirect: 'manual',
      signal: AbortSignal.timeout(8000)
    });
    return res.status === 200 || (res.status >= 300 && res.status < 400) || res.status === 405;
  } catch {
    return false;
  }
}

async function fetchLatestReleaseViaWebRedirect({ repository, currentVersion, fetchImpl }) {
  const userAgent = `agy-commit-pilot/${currentVersion}`;
  const latestPageUrl = `https://github.com/${repository}/releases/latest`;
  const res = await fetchImpl(latestPageUrl, {
    headers: {
      'User-Agent': userAgent,
      Accept: 'text/html,application/xhtml+xml'
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(8000)
  });

  if (res.status === 404) {
    return { notFound: true };
  }

  let candidateUrl = '';
  if (res.status >= 300 && res.status < 400) {
    candidateUrl = getHeader(res, 'location');
  } else if (res.ok && res.url) {
    candidateUrl = res.url;
  } else {
    throw new Error(`GitHub Releases 网页通道返回 HTTP ${res.status}`);
  }

  const tagMatch = String(candidateUrl || '').match(/\/releases\/tag\/([^/?#]+)/i);
  if (!tagMatch) {
    if (/\/releases\/?$/i.test(String(candidateUrl || ''))) {
      return { notFound: true };
    }
    throw new Error('无法从 GitHub Releases 重定向地址解析版本号');
  }

  const releaseTag = decodeURIComponent(tagMatch[1]).trim();
  const latestVersion = releaseTag.replace(/^v/i, '') || currentVersion;
  const releaseUrl = `https://github.com/${repository}/releases/tag/${encodeURIComponent(releaseTag)}`;
  const remoteNewer = compareSemver(latestVersion, currentVersion) > 0;

  let bundleAsset = null;
  let shaAsset = null;
  if (remoteNewer) {
    const assetName = `agy-commit-pilot-v${latestVersion}.tar.gz`;
    const assetUrl = `https://github.com/${repository}/releases/download/${encodeURIComponent(releaseTag)}/${assetName}`;
    const shaName = `${assetName}.sha256`;
    const shaUrl = `${assetUrl}.sha256`;
    const hasAsset = await probeReleaseAsset(fetchImpl, assetUrl, userAgent);
    if (hasAsset) {
      bundleAsset = { name: assetName, browser_download_url: assetUrl, size: 0 };
      const hasSha = await probeReleaseAsset(fetchImpl, shaUrl, userAgent);
      shaAsset = hasSha ? { name: shaName, browser_download_url: shaUrl } : null;
    }
  }

  return {
    notFound: false,
    releaseTag,
    releaseName: releaseTag,
    releaseNotes: '',
    releaseUrl,
    publishedAt: '',
    bundleAsset,
    shaAsset
  };
}

export async function checkGithubReleaseUpdate(
  pluginRoot = PLUGIN_ROOT,
  { fetchImpl = fetch, repoOverride, token, useCache = true } = {}
) {
  const localInfo = checkLocalSourceUpdate(pluginRoot);
  const currentVersion = localInfo.currentVersion;
  const repository = parseGithubRepo(pluginRoot, repoOverride);
  const checkedAt = new Date().toISOString();
  const apiUrl = `https://api.github.com/repos/${repository}/releases/latest`;
  const resolvedToken = resolveGithubToken(token);
  const userAgent = `agy-commit-pilot/${currentVersion}`;

  const toNoReleaseResult = () => {
    if (localInfo.hasUpdate) return { ...localInfo, checkedAt };
    return {
      ...localInfo,
      repository,
      channel: 'github-release',
      latestVersion: currentVersion,
      releaseUrl: `https://github.com/${repository}/releases`,
      hasUpdate: false,
      canAutoApply: false,
      checkedAt,
      reason: 'GitHub 仓库暂无已发布的 Release 版本'
    };
  };

  const toWebRedirectResult = (webRelease) => {
    if (webRelease.notFound) return toNoReleaseResult();
    return buildReleaseUpdateInfo({
      localInfo,
      repository,
      checkedAt,
      releaseTag: webRelease.releaseTag,
      releaseName: webRelease.releaseName,
      releaseNotes: webRelease.releaseNotes,
      releaseUrl: webRelease.releaseUrl,
      publishedAt: webRelease.publishedAt,
      bundleAsset: webRelease.bundleAsset,
      shaAsset: webRelease.shaAsset
    });
  };

  try {
    if (!resolvedToken && useCache && Date.now() < apiRateLimitUntilMs) {
      try {
        const webRelease = await fetchLatestReleaseViaWebRedirect({
          repository,
          currentVersion,
          fetchImpl
        });
        return toWebRedirectResult(webRelease);
      } catch {
        throw new Error(
          'GitHub API 请求频率受限（HTTP 403），且网页回退通道不可用，请切换代理节点、稍后重试或前往 Releases 手动下载'
        );
      }
    }

    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': userAgent
    };
    if (resolvedToken) {
      headers.Authorization = `Bearer ${resolvedToken}`;
    }
    const cached = useCache ? apiEtagCache.get(apiUrl) : null;
    if (cached?.etag) {
      headers['If-None-Match'] = cached.etag;
    }

    const res = await fetchImpl(apiUrl, {
      headers,
      signal: AbortSignal.timeout(8000)
    });

    let release = null;
    if (res.status === 304 && cached?.release) {
      release = cached.release;
    } else if (res.status === 404) {
      return toNoReleaseResult();
    } else if (res.status === 403 || res.status === 429) {
      const detail = await res.text().catch(() => '');
      if (!resolvedToken && useCache && isRateLimitResponse(res.status, detail, res)) {
        apiRateLimitUntilMs = Date.now() + computeRateLimitCooldownMs(res);
      }
      try {
        const webRelease = await fetchLatestReleaseViaWebRedirect({
          repository,
          currentVersion,
          fetchImpl
        });
        return toWebRedirectResult(webRelease);
      } catch {
        throw new Error(formatGithubApiError(res.status, detail, res, { fallbackFailed: true }));
      }
    } else if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(formatGithubApiError(res.status, detail, res));
    } else {
      release = await res.json();
      const etag = getHeader(res, 'etag');
      if (useCache && etag) {
        apiEtagCache.set(apiUrl, { etag, release });
      }
    }

    const releaseTag = String(release?.tag_name || '').trim();
    const assets = Array.isArray(release?.assets) ? release.assets : [];

    const bundleAsset =
      assets.find((a) => /^agy-commit-pilot.*\.tar\.gz$/i.test(String(a?.name || ''))) ||
      assets.find((a) => /\.tar\.gz$/i.test(String(a?.name || ''))) ||
      null;
    const shaAsset = bundleAsset
      ? assets.find((a) => a?.name === `${bundleAsset.name}.sha256`) ||
        assets.find((a) => /\.sha256$/i.test(String(a?.name || ''))) ||
        null
      : null;

    return buildReleaseUpdateInfo({
      localInfo,
      repository,
      checkedAt,
      releaseTag,
      releaseName: release?.name || releaseTag,
      releaseNotes: release?.body,
      releaseUrl: release?.html_url,
      publishedAt: release?.published_at,
      bundleAsset,
      shaAsset
    });
  } catch (err) {
    if (localInfo.hasUpdate) {
      return {
        ...localInfo,
        checkedAt,
        error: err instanceof Error ? err.message : String(err)
      };
    }
    return {
      ...localInfo,
      repository,
      channel: 'github-release',
      releaseUrl: `https://github.com/${repository}/releases`,
      hasUpdate: false,
      canAutoApply: false,
      checkedAt,
      error: err instanceof Error ? err.message : String(err),
      reason: `检查 GitHub 更新失败：${err instanceof Error ? err.message : String(err)}`
    };
  }
}

function collectFiles(rootDir, relBase = '') {
  const list = [];
  const full = join(rootDir, relBase);
  if (!existsSync(full)) return list;
  const st = lstatSync(full);
  if (st.isDirectory()) {
    for (const name of readdirSync(full)) {
      if (name === '.DS_Store') continue;
      list.push(...collectFiles(rootDir, relBase ? join(relBase, name) : name));
    }
  } else if (st.isFile()) {
    list.push({
      path: relBase.replace(/\\/g, '/'),
      sha256: sha256Bytes(readFileSync(full))
    });
  }
  return list;
}

function resolveExtractedPluginRoot(extractDir) {
  if (existsSync(join(extractDir, 'plugin.json'))) {
    return extractDir;
  }
  const entries = readdirSync(extractDir, { withFileTypes: true }).filter(
    (e) => e.isDirectory() && e.name !== '__MACOSX'
  );
  if (entries.length === 1) {
    const candidate = join(extractDir, entries[0].name);
    if (existsSync(join(candidate, 'plugin.json'))) {
      return candidate;
    }
  }
  throw new Error('Release 压缩包格式无效：未找到 plugin.json');
}

function resolveDefaultDataDir() {
  if (process.env.PLUGIN_DATA) return process.env.PLUGIN_DATA;
  const appData = process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity');
  return join(appData, 'plugin_data', 'agy-commit-pilot');
}

export async function applyGithubReleaseUpdate(
  pluginRoot = PLUGIN_ROOT,
  {
    fetchImpl = fetch,
    execFileImpl = execFileAsync,
    renameSyncImpl = renameSync,
    dataDir = resolveDefaultDataDir(),
    repoOverride,
    token,
    useCache = true,
    onProgress
  } = {}
) {
  const report = (status, extra = {}) => {
    try {
      onProgress?.({ status, ...extra });
    } catch {
      // Ignore progress listener errors.
    }
  };

  report('preparing');
  const info = await checkGithubReleaseUpdate(pluginRoot, { fetchImpl, repoOverride, token, useCache });
  if (info.mode === 'link' || info.mode === 'source') {
    return { applied: false, updateInfo: info };
  }

  if (info.channel === 'local-source' && info.hasUpdate && info.sourceRoot) {
    report('installing', { version: info.latestVersion || '' });
    const { installPlugin } = await import('../scripts/install.mjs');
    const result = await installPlugin({ source: info.sourceRoot });
    const nextInfo = await checkGithubReleaseUpdate(pluginRoot, { fetchImpl, repoOverride, token, useCache });
    return { applied: true, result, updateInfo: nextInfo };
  }

  if (!info.hasUpdate || !info.assetUrl) {
    return { applied: false, updateInfo: info };
  }

  const targetVersion = info.latestVersion || '';
  const stamp = `${Date.now()}-${process.pid}`;
  const stageRoot = join(dataDir, 'staging', `release-${stamp}`);
  const extractDir = join(stageRoot, 'extracted');
  const backupDir = join(dataDir, 'backups', `release-${stamp}`);
  const archivePath = join(stageRoot, info.assetName || 'release.tar.gz');

  mkdirSync(extractDir, { recursive: true });

  try {
    report('downloading', { version: targetVersion });
    const res = await fetchImpl(info.assetUrl, {
      headers: { 'User-Agent': `agy-commit-pilot/${info.currentVersion}` },
      redirect: 'follow',
      signal: AbortSignal.timeout(60_000)
    });
    if (!res.ok) {
      throw new Error(`下载 Release 资源失败 (HTTP ${res.status})`);
    }
    const archiveBuf = Buffer.from(await res.arrayBuffer());
    if (archiveBuf.length === 0) {
      throw new Error('下载的 Release 资源包为空');
    }

    report('verifying', { version: targetVersion });
    if (info.sha256Url) {
      const shaRes = await fetchImpl(info.sha256Url, {
        headers: { 'User-Agent': `agy-commit-pilot/${info.currentVersion}` },
        redirect: 'follow',
        signal: AbortSignal.timeout(15_000)
      });
      if (!shaRes.ok) {
        throw new Error(`下载 SHA-256 校验文件失败 (HTTP ${shaRes.status})`);
      }
      const shaText = await shaRes.text();
      const match = shaText.match(/\b([a-f0-9]{64})\b/i);
      if (!match) {
        throw new Error('SHA-256 校验文件格式无效');
      }
      const actualHex = sha256Bytes(archiveBuf);
      if (actualHex.toLowerCase() !== match[1].toLowerCase()) {
        throw new Error('Release 资源包 SHA-256 校验不匹配，已中止更新');
      }
    }

    report('installing', { version: targetVersion });
    writeFileSync(archivePath, archiveBuf);
    await execFileImpl('tar', ['-xzf', archivePath, '-C', extractDir], { timeout: 30_000 });

    const newRoot = resolveExtractedPluginRoot(extractDir);
    for (const required of ['plugin.json', 'package.json', 'server/index.mjs', 'dist/app.html']) {
      if (!existsSync(join(newRoot, required))) {
        throw new Error(`Release 资源包不完整：缺少 ${required}`);
      }
    }

    if (!existsSync(join(newRoot, 'node_modules')) && existsSync(join(pluginRoot, 'node_modules'))) {
      cpSync(join(pluginRoot, 'node_modules'), join(newRoot, 'node_modules'), {
        recursive: true,
        dereference: true
      });
    }

    const files = [];
    for (const item of readdirSync(newRoot)) {
      if (item === 'node_modules' || item === '.DS_Store' || item === '.install-manifest.json') continue;
      files.push(...collectFiles(newRoot, item));
    }

    const manifest = {
      name: 'agy-commit-pilot',
      version: info.latestVersion || getPluginVersion(newRoot),
      mode: 'github-release',
      repository: info.repository,
      releaseTag: info.releaseTag,
      installedAt: new Date().toISOString(),
      files
    };
    writeFileSync(join(newRoot, '.install-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {
      mode: 0o600
    });

    const previousManifest = readInstalledManifest(pluginRoot);
    const swapResult = replaceDirectorySafely({
      sourceDir: newRoot,
      targetDir: pluginRoot,
      backupDir,
      previousManifest,
      verifyFiles: files,
      renameSyncImpl
    });

    let refresh = { refreshed: false };
    try {
      const { refreshMcpIfRunning } = await import('../scripts/install.mjs');
      refresh = await refreshMcpIfRunning();
    } catch {
      // Ignore refresh failure if running outside Antigravity LS env.
    }

    const nextInfo = {
      ...info,
      currentVersion: manifest.version,
      mode: 'github-release',
      hasUpdate: false,
      canAutoApply: false,
      reason: `已成功更新至 ${info.releaseTag || `v${manifest.version}`}，重启或重新打开面板后立即生效`
    };

    return {
      applied: true,
      version: manifest.version,
      releaseTag: info.releaseTag,
      strategy: swapResult.strategy,
      refresh,
      updateInfo: nextInfo
    };
  } finally {
    try {
      if (existsSync(stageRoot)) rmSync(stageRoot, { recursive: true, force: true });
    } catch {
      // Ignore staging cleanup failure.
    }
  }
}
