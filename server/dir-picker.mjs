import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const PICKER_TIMEOUT_MS = 120_000;

function normalizeExistingDir(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return '';
  try {
    const abs = resolve(targetPath.trim());
    if (!existsSync(abs)) return '';
    return statSync(abs).isDirectory() ? abs : resolve(abs, '..');
  } catch {
    return '';
  }
}

function normalizePickedPath(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if (trimmed === '/') return '/';
  return trimmed.replace(/[\\/]+$/, '') || '/';
}

function isUserCancelled(err) {
  const code = err?.code;
  const text = `${err?.stderr || ''}\n${err?.message || ''}`;
  return code === 1 || /-128/.test(text) || /user cancel/i.test(text);
}

export async function pickDirectory({
  defaultPath,
  platform = process.platform,
  execFileImpl = execFileAsync
} = {}) {
  const startDir = normalizeExistingDir(defaultPath);

  if (platform === 'darwin') {
    const script = [
      'on run argv',
      '  set promptText to "选择本地 Git 仓库目录"',
      '  if (count of argv) > 0 and item 1 of argv is not "" then',
      '    set startDir to POSIX file (item 1 of argv)',
      '    return POSIX path of (choose folder with prompt promptText default location startDir)',
      '  else',
      '    return POSIX path of (choose folder with prompt promptText)',
      '  end if',
      'end run'
    ].join('\n');

    try {
      const { stdout } = await execFileImpl('osascript', ['-e', script, startDir], {
        timeout: PICKER_TIMEOUT_MS,
        encoding: 'utf8'
      });
      const picked = normalizePickedPath(stdout);
      return picked ? { cancelled: false, path: picked } : { cancelled: true, path: null };
    } catch (err) {
      if (isUserCancelled(err)) {
        return { cancelled: true, path: null };
      }
      throw new Error(`无法打开 macOS 文件夹选择器：${err.message}`);
    }
  }

  if (platform === 'win32') {
    const psScript = [
      '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false',
      '$OutputEncoding = [Console]::OutputEncoding',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$dialog.Description = "选择本地 Git 仓库目录"',
      '$dialog.ShowNewFolderButton = $false',
      'if ($env:COMMIT_PILOT_PICKER_DEFAULT -and (Test-Path -LiteralPath $env:COMMIT_PILOT_PICKER_DEFAULT)) {',
      '  $dialog.SelectedPath = $env:COMMIT_PILOT_PICKER_DEFAULT',
      '}',
      'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {',
      '  Write-Output $dialog.SelectedPath',
      '}'
    ].join('; ');

    try {
      const { stdout } = await execFileImpl(
        'powershell.exe',
        ['-NoProfile', '-STA', '-Command', psScript],
        {
          timeout: PICKER_TIMEOUT_MS,
          encoding: 'utf8',
          windowsHide: true,
          env: { ...process.env, COMMIT_PILOT_PICKER_DEFAULT: startDir }
        }
      );
      const picked = normalizePickedPath(stdout);
      return picked ? { cancelled: false, path: picked } : { cancelled: true, path: null };
    } catch (err) {
      if (isUserCancelled(err)) {
        return { cancelled: true, path: null };
      }
      throw new Error(`无法打开 Windows 文件夹选择器：${err.message}`);
    }
  }

  if (platform === 'linux') {
    const zenityArgs = ['--file-selection', '--directory', '--title=选择本地 Git 仓库目录'];
    if (startDir) zenityArgs.push(`--filename=${startDir}/`);
    try {
      const { stdout } = await execFileImpl('zenity', zenityArgs, {
        timeout: PICKER_TIMEOUT_MS,
        encoding: 'utf8'
      });
      const picked = normalizePickedPath(stdout);
      return picked ? { cancelled: false, path: picked } : { cancelled: true, path: null };
    } catch (err) {
      if (err?.code === 'ENOENT') {
        try {
          const kdialogArgs = ['--getexistingdirectory', startDir || '.'];
          const { stdout } = await execFileImpl('kdialog', kdialogArgs, {
            timeout: PICKER_TIMEOUT_MS,
            encoding: 'utf8'
          });
          const picked = normalizePickedPath(stdout);
          return picked ? { cancelled: false, path: picked } : { cancelled: true, path: null };
        } catch (kErr) {
          if (isUserCancelled(kErr)) return { cancelled: true, path: null };
          throw new Error('未检测到 zenity 或 kdialog，请手动输入本地 Git 仓库路径');
        }
      }
      if (isUserCancelled(err)) {
        return { cancelled: true, path: null };
      }
      throw new Error(`无法打开 Linux 文件夹选择器：${err.message}`);
    }
  }

  throw new Error(`当前平台 (${platform}) 暂不支持系统文件夹选择器，请手动输入路径`);
}
