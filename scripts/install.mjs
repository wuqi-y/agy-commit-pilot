import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_SOURCE = resolve(__dirname, '..');

const RUNTIME_ITEMS = [
  'plugin.json',
  'mcp_config.json',
  'package.json',
  'README.md',
  'assets',
  'rules',
  'skills',
  'sidecars',
  'server',
  'dist',
  'scripts'
];

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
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
      sha256: sha256(readFileSync(full))
    });
  }
  return list;
}

export function getInstallPaths(home = homedir()) {
  const root = join(resolve(home), '.gemini');
  return {
    home: resolve(home),
    pluginsDir: join(root, 'config', 'plugins'),
    installedDir: join(root, 'config', 'plugins', 'agy-commit-pilot'),
    dataDir: join(root, 'antigravity', 'plugin_data', 'agy-commit-pilot')
  };
}

export async function refreshMcpIfRunning() {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const token = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !token) return { refreshed: false, reason: 'no-ls-env' };
  try {
    const res = await fetch(
      `http://${addr}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': token
        },
        body: JSON.stringify({ serverName: 'agy-commit-pilot_commit-pilot' }),
        signal: AbortSignal.timeout(5000)
      }
    );
    return { refreshed: res.ok, status: res.status };
  } catch (err) {
    return { refreshed: false, reason: err.message };
  }
}

export async function installPlugin({
  source = DEFAULT_SOURCE,
  home = homedir(),
  link = false
} = {}) {
  const srcRoot = resolve(source);
  const paths = getInstallPaths(home);

  if (!existsSync(join(srcRoot, 'plugin.json'))) {
    throw new Error(`无效的插件源码目录：缺少 plugin.json (${srcRoot})`);
  }
  if (!existsSync(join(srcRoot, 'dist', 'app.html'))) {
    throw new Error('缺少前端构建产物 dist/app.html，请先运行 npm run build');
  }

  const pkg = JSON.parse(readFileSync(join(srcRoot, 'package.json'), 'utf8'));
  mkdirSync(paths.pluginsDir, { recursive: true });
  mkdirSync(paths.dataDir, { recursive: true });

  if (link) {
    if (existsSync(paths.installedDir) || (() => { try { lstatSync(paths.installedDir); return true; } catch { return false; } })()) {
      rmSync(paths.installedDir, { recursive: true, force: true });
    }
    symlinkSync(srcRoot, paths.installedDir, process.platform === 'win32' ? 'junction' : 'dir');
    const refresh = await refreshMcpIfRunning();
    return {
      ok: true,
      mode: 'link',
      version: pkg.version,
      source: srcRoot,
      destination: paths.installedDir,
      dataDir: paths.dataDir,
      refresh
    };
  }

  // Atomic copy installation with staging, hash verification, and rollback backup.
  const stamp = `${Date.now()}-${process.pid}`;
  const stageDir = join(paths.dataDir, 'staging', stamp);
  const backupDir = join(paths.dataDir, 'backups', stamp);
  mkdirSync(stageDir, { recursive: true });

  let movedOldToBackup = false;
  try {
    for (const item of RUNTIME_ITEMS) {
      const from = join(srcRoot, item);
      if (existsSync(from)) {
        cpSync(from, join(stageDir, item), { recursive: true, dereference: true });
      }
    }
    // Copy runtime dependencies (@modelcontextprotocol/sdk and zod) so installed plugin works standalone.
    const runtimeNm = join(srcRoot, 'node_modules');
    if (existsSync(runtimeNm)) {
      cpSync(runtimeNm, join(stageDir, 'node_modules'), { recursive: true, dereference: true });
    }

    const files = [];
    for (const item of RUNTIME_ITEMS) {
      if (existsSync(join(stageDir, item))) {
        files.push(...collectFiles(stageDir, item));
      }
    }

    const manifest = {
      name: 'agy-commit-pilot',
      version: pkg.version,
      mode: 'copy',
      sourceRoot: srcRoot,
      installedAt: new Date().toISOString(),
      files
    };
    writeFileSync(join(stageDir, '.install-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });

    if (existsSync(paths.installedDir) || (() => { try { lstatSync(paths.installedDir); return true; } catch { return false; } })()) {
      const st = lstatSync(paths.installedDir);
      if (st.isSymbolicLink()) {
        unlinkSync(paths.installedDir);
      } else {
        mkdirSync(dirname(backupDir), { recursive: true });
        renameSync(paths.installedDir, backupDir);
        movedOldToBackup = true;
      }
    }

    renameSync(stageDir, paths.installedDir);

    // Post-install integrity check.
    for (const f of files) {
      const target = join(paths.installedDir, f.path);
      if (!existsSync(target) || sha256(readFileSync(target)) !== f.sha256) {
        throw new Error(`安装校验失败：${f.path}`);
      }
    }

    if (movedOldToBackup && existsSync(backupDir)) {
      rmSync(backupDir, { recursive: true, force: true });
    }

    const refresh = await refreshMcpIfRunning();
    return {
      ok: true,
      mode: 'copy',
      version: pkg.version,
      source: srcRoot,
      destination: paths.installedDir,
      dataDir: paths.dataDir,
      refresh
    };
  } catch (err) {
    if (movedOldToBackup && existsSync(backupDir) && !existsSync(paths.installedDir)) {
      try {
        renameSync(backupDir, paths.installedDir);
      } catch {
        // Best-effort rollback.
      }
    }
    throw err;
  } finally {
    if (existsSync(stageDir)) {
      rmSync(stageDir, { recursive: true, force: true });
    }
  }
}

const isCli = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isCli) {
  const args = process.argv.slice(2);
  const link = args.includes('--link');
  const homeIdx = args.indexOf('--home');
  const home = homeIdx >= 0 ? args[homeIdx + 1] : homedir();
  const srcIdx = args.indexOf('--source');
  const source = srcIdx >= 0 ? args[srcIdx + 1] : DEFAULT_SOURCE;
  installPlugin({ source, home, link })
    .then((res) => {
      if (args.includes('--json')) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`已安装 Commit Pilot v${res.version} (${res.mode} 模式)`);
        console.log(`插件目录：${res.destination}`);
        console.log(`配置与数据目录（更新保留）：${res.dataDir}`);
      }
    })
    .catch((err) => {
      console.error('安装失败：' + err.message);
      process.exitCode = 1;
    });
}
