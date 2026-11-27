import { execFileSync } from 'node:child_process';
import { existsSync, renameSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const viteBin = join(rootDir, 'node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite');

execFileSync(viteBin, ['build', '--config', 'ui/vite.config.ts'], {
  cwd: rootDir,
  stdio: 'inherit'
});

const builtIndex = join(rootDir, 'dist', 'index.html');
const outHtml = join(rootDir, 'dist', 'app.html');
if (existsSync(builtIndex)) {
  renameSync(builtIndex, outHtml);
}
if (!existsSync(outHtml)) {
  throw new Error('Build finished without producing dist/app.html');
}
const bytes = statSync(outHtml).size;
console.log(`[build] dist/app.html ready (${(bytes / 1024).toFixed(1)} KiB)`);
