import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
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

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = resolve(__dirname, '..');
export const DEFAULT_GITHUB_REPO = 'wuqi-y/agy-commit-pilot';

export function sha256Bytes(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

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

export async function checkGithubReleaseUpdate(
  pluginRoot = PLUGIN_ROOT,
  { fetchImpl = fetch, repoOverride } = {}
) {
  const localInfo = checkLocalSourceUpdate(pluginRoot);
  const currentVersion = localInfo.currentVersion;
  const repository = parseGithubRepo(pluginRoot, repoOverride);
  const checkedAt = new Date().toISOString();
  const apiUrl = `https://api.github.com/repos/${repository}/releases/latest`;

  try {
    const res = await fetchImpl(apiUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `agy-commit-pilot/${currentVersion}`
      },
      signal: AbortSignal.timeout(8000)
    });

    if (res.status === 404) {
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
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`GitHub API HTTP ${res.status}${detail ? `: ${detail.slice(0, 120)}` : ''}`);
    }

    const release = await res.json();
    const releaseTag = String(release?.tag_name || '').trim();
    const latestVersion = releaseTag.replace(/^v/i, '') || currentVersion;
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

    const remoteNewer = compareSemver(latestVersion, currentVersion) > 0;
    const isReadonlyMode = localInfo.mode === 'link' || localInfo.mode === 'source';

    if (!remoteNewer && localInfo.hasUpdate) {
      return {
        ...localInfo,
        releaseTag,
        releaseUrl: release?.html_url || `https://github.com/${repository}/releases`,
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
      releaseName: release?.name || releaseTag,
      releaseNotes: typeof release?.body === 'string' ? release.body.trim().slice(0, 1200) : '',
      releaseUrl: release?.html_url || `https://github.com/${repository}/releases`,
      publishedAt: release?.published_at || '',
      assetName: bundleAsset?.name || '',
      assetUrl: bundleAsset?.browser_download_url || '',
      assetSize: typeof bundleAsset?.size === 'number' ? bundleAsset.size : 0,
      sha256Url: shaAsset?.browser_download_url || '',
      hasUpdate: remoteNewer,
      canAutoApply: Boolean(remoteNewer && !isReadonlyMode && bundleAsset?.browser_download_url),
      checkedAt,
      reason
    };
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
    dataDir = resolveDefaultDataDir(),
    repoOverride
  } = {}
) {
  const info = await checkGithubReleaseUpdate(pluginRoot, { fetchImpl, repoOverride });
  if (info.mode === 'link' || info.mode === 'source') {
    return { applied: false, updateInfo: info };
  }

  if (info.channel === 'local-source' && info.hasUpdate && info.sourceRoot) {
    const { installPlugin } = await import('../scripts/install.mjs');
    const result = await installPlugin({ source: info.sourceRoot });
    const nextInfo = await checkGithubReleaseUpdate(pluginRoot, { fetchImpl, repoOverride });
    return { applied: true, result, updateInfo: nextInfo };
  }

  if (!info.hasUpdate || !info.assetUrl) {
    return { applied: false, updateInfo: info };
  }

  const stamp = `${Date.now()}-${process.pid}`;
  const stageRoot = join(dataDir, 'staging', `release-${stamp}`);
  const extractDir = join(stageRoot, 'extracted');
  const backupDir = join(dataDir, 'backups', `release-${stamp}`);
  const archivePath = join(stageRoot, info.assetName || 'release.tar.gz');

  mkdirSync(extractDir, { recursive: true });
  let movedOldToBackup = false;

  try {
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

    if (existsSync(pluginRoot)) {
      mkdirSync(dirname(backupDir), { recursive: true });
      renameSync(pluginRoot, backupDir);
      movedOldToBackup = true;
    }

    mkdirSync(dirname(pluginRoot), { recursive: true });
    renameSync(newRoot, pluginRoot);

    for (const f of files) {
      const target = join(pluginRoot, f.path);
      if (!existsSync(target) || sha256Bytes(readFileSync(target)) !== f.sha256) {
        throw new Error(`更新文件校验失败：${f.path}`);
      }
    }

    if (movedOldToBackup && existsSync(backupDir)) {
      rmSync(backupDir, { recursive: true, force: true });
    }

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
      refresh,
      updateInfo: nextInfo
    };
  } catch (err) {
    if (movedOldToBackup && existsSync(backupDir)) {
      try {
        if (existsSync(pluginRoot)) rmSync(pluginRoot, { recursive: true, force: true });
        renameSync(backupDir, pluginRoot);
      } catch {
        // Ignore rollback failure.
      }
    }
    throw err;
  } finally {
    try {
      if (existsSync(stageRoot)) rmSync(stageRoot, { recursive: true, force: true });
    } catch {
      // Ignore staging cleanup failure.
    }
  }
}
