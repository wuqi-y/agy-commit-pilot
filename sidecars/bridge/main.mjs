import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { startCommitPilotGlobalNotifier } from './cdp-host.mjs';

function getAppDataDir() {
  return process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity');
}

function getDataDir() {
  const dir = join(getAppDataDir(), 'plugin_data', 'agy-commit-pilot');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function getRuntimeFile() {
  return join(getDataDir(), 'ls-runtime.json');
}

// Release cwd from the plugin directory so Windows self-updates never hit EBUSY on sidecars/bridge.
try {
  process.chdir(getDataDir());
} catch {
  // Ignore chdir errors.
}

function writeRuntimeState() {
  const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS || '';
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN || '';
  if (!lsAddress || !csrfToken) return;
  const payload = {
    lsAddress,
    csrfToken,
    agentApiExe: process.env.ANTIGRAVITY_AGENTAPI_EXE || '',
    appDataDir: getAppDataDir(),
    projectId: process.env.ANTIGRAVITY_PROJECT_ID || '',
    conversationId: process.env.ANTIGRAVITY_CONVERSATION_ID || '',
    pid: process.pid,
    updatedAt: new Date().toISOString()
  };
  writeFileSync(getRuntimeFile(), JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
}

writeRuntimeState();
const heartbeat = setInterval(writeRuntimeState, 30_000);
heartbeat.unref?.();

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(heartbeat);
  try {
    await stopNotifier();
  } catch {
    // Ignore notifier cleanup errors on exit.
  }
  try {
    unlinkSync(getRuntimeFile());
  } catch {
    // Ignore cleanup errors on exit.
  }
  process.exit(0);
}

const stopNotifier = startCommitPilotGlobalNotifier({
  dataDir: getDataDir(),
  onRestartRequested: () => {
    void shutdown();
  }
});

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});
