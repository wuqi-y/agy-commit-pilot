import { existsSync, lstatSync, rmSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getInstallPaths } from './install.mjs';

export function uninstallPlugin({ home = homedir(), keepConfig = true } = {}) {
  const paths = getInstallPaths(home);
  let removedPlugin = false;
  try {
    const st = lstatSync(paths.installedDir);
    if (st.isSymbolicLink()) {
      unlinkSync(paths.installedDir);
    } else {
      rmSync(paths.installedDir, { recursive: true, force: true });
    }
    removedPlugin = true;
  } catch {
    removedPlugin = false;
  }

  let removedData = false;
  if (!keepConfig && existsSync(paths.dataDir)) {
    rmSync(paths.dataDir, { recursive: true, force: true });
    removedData = true;
  }

  return {
    ok: true,
    removedPlugin,
    removedData,
    keptConfig: keepConfig,
    installedDir: paths.installedDir,
    dataDir: paths.dataDir
  };
}

const isCli = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isCli) {
  const args = process.argv.slice(2);
  const keepConfig = !args.includes('--purge');
  const homeIdx = args.indexOf('--home');
  const home = homeIdx >= 0 ? args[homeIdx + 1] : homedir();
  const res = uninstallPlugin({ home, keepConfig });
  if (args.includes('--json')) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(res.removedPlugin ? `已移除插件：${res.installedDir}` : '插件目录不存在，无需移除');
    console.log(res.keptConfig ? `已保留个人配置与 Prompt：${res.dataDir}` : `已清理数据目录：${res.dataDir}`);
  }
}
