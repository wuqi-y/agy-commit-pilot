import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, '..');

const RUNTIME_ITEMS = [
  'plugin.json',
  'mcp_config.json',
  'package.json',
  'package-lock.json',
  'README.md',
  'README.zh-CN.md',
  'assets',
  'rules',
  'skills',
  'sidecars',
  'server',
  'dist',
  'scripts'
];

function collectProductionDeps(rootDir) {
  const lockPath = join(rootDir, 'package-lock.json');
  if (!existsSync(lockPath)) return null;
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  const packages = lock.packages || {};
  const deps = [];
  for (const [pkgKey, meta] of Object.entries(packages)) {
    if (!pkgKey.startsWith('node_modules/') || meta?.dev) continue;
    deps.push(pkgKey);
  }
  return deps;
}

export function packageRelease({ rootDir = ROOT_DIR, outDir = join(ROOT_DIR, 'release') } = {}) {
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const version = pkg.version || '0.0.0';
  const distHtml = join(rootDir, 'dist', 'app.html');
  if (!existsSync(distHtml)) {
    throw new Error('缺少 dist/app.html，请先运行 npm run build');
  }

  mkdirSync(outDir, { recursive: true });
  const stageBase = mkdirSync(join(tmpdir(), `cp-rel-${Date.now()}-${process.pid}`), { recursive: true });
  const bundleName = `agy-commit-pilot-v${version}`;
  const bundleDir = join(stageBase, bundleName);
  mkdirSync(bundleDir, { recursive: true });

  try {
    for (const item of RUNTIME_ITEMS) {
      const src = join(rootDir, item);
      if (existsSync(src)) {
        cpSync(src, join(bundleDir, item), { recursive: true, dereference: true });
      }
    }

    const prodDeps = collectProductionDeps(rootDir);
    if (prodDeps && prodDeps.length > 0) {
      for (const relPath of prodDeps) {
        const src = join(rootDir, relPath);
        const dst = join(bundleDir, relPath);
        if (existsSync(src)) {
          mkdirSync(dirname(dst), { recursive: true });
          cpSync(src, dst, { recursive: true, dereference: true });
        }
      }
    } else if (existsSync(join(rootDir, 'node_modules'))) {
      cpSync(join(rootDir, 'node_modules'), join(bundleDir, 'node_modules'), {
        recursive: true,
        dereference: true
      });
    }

    const archiveName = `${bundleName}.tar.gz`;
    const archivePath = join(outDir, archiveName);
    execFileSync('tar', ['-czf', archivePath, '-C', stageBase, bundleName], { stdio: 'inherit' });

    const sha256 = createHash('sha256').update(readFileSync(archivePath)).digest('hex');
    const shaPath = `${archivePath}.sha256`;
    writeFileSync(shaPath, `${sha256}  ${archiveName}\n`, 'utf8');

    return { version, archiveName, archivePath, shaPath, sha256 };
  } finally {
    rmSync(stageBase, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = packageRelease();
  console.log(`[release] ${result.archivePath}`);
  console.log(`[sha256]  ${result.sha256}`);
}
