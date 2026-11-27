import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function getAppDataDir() {
  return process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity');
}

function getRuntimeFile() {
  const dir = join(getAppDataDir(), 'plugin_data', 'agy-commit-pilot');
  mkdirSync(dir, { recursive: true });
  return join(dir, 'ls-runtime.json');
}

// Release cwd from the plugin directory so Windows self-updates never hit EBUSY on sidecars/bridge.
try {
  const dataDir = join(getAppDataDir(), 'plugin_data', 'agy-commit-pilot');
  mkdirSync(dataDir, { recursive: true });
  process.chdir(dataDir);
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

function shutdown() {
  clearInterval(heartbeat);
  try {
    unlinkSync(getRuntimeFile());
  } catch {
    // Ignore cleanup errors on exit.
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
