import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = resolve(__dirname, '..');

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

export function getPluginVersion(pluginRoot = PLUGIN_ROOT) {
  try {
    const pkg = JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf8'));
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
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

export function checkLocalSourceUpdate(pluginRoot = PLUGIN_ROOT) {
  const currentVersion = getPluginVersion(pluginRoot);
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
  if (!sourceRoot) {
    sourceRoot = pluginRoot;
  }

  const runningFromSource = resolve(realpathSync(pluginRoot)) === resolve(realpathSync(sourceRoot));
  if (runningFromSource) {
    return {
      currentVersion,
      sourceVersion: currentVersion,
      mode: isSymlink ? 'link' : 'source',
      sourceRoot,
      hasUpdate: false,
      reason: isSymlink ? '当前为开发软链模式，源码修改已直接生效' : '当前直接从源码目录运行'
    };
  }

  if (!existsSync(join(sourceRoot, 'package.json'))) {
    return {
      currentVersion,
      sourceVersion: null,
      mode: manifest?.mode || 'copy',
      sourceRoot,
      hasUpdate: false,
      reason: '未找到原始源码目录，请从项目目录重新运行 install.sh / install.ps1'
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

  return {
    currentVersion,
    sourceVersion,
    mode: manifest?.mode || 'copy',
    sourceRoot,
    hasUpdate: versionNewer || filesChanged,
    reason: versionNewer
      ? `发现源码新版本 v${sourceVersion}`
      : filesChanged
        ? '检测到源码目录有未同步的新构建改动'
        : '当前已是最新版本'
  };
}
