import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, posix, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PromptStore } from '../../server/prompt-store.mjs';
import { saveHostTheme } from '../../server/preload-cache.mjs';
import { createUpdateCheckStore, createUpdateManager } from '../../server/update-notice.mjs';
import {
  PLUGIN_ROOT,
  checkGithubReleaseUpdate,
  getPluginVersion
} from '../../server/updater.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const NATIVE_UI_PATH = join(__dirname, 'native-ui.js');

const HUB_TITLE_RE =
  /(?:(?:^| - |\(\d+\) )Antigravity(?:\s*(?:\([^)]+\)|\[[^\]]+\]))?|(?:\s|^)(?:\((?:SSH|WSL):\s*[^)]+\)|\[(?:SSH|WSL):\s*[^\]]+\]))$/;
const HUB_PATH_RE = /^\/(?:c\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}|powertools|customizations|automations)(?:\/|$)/;

export function antigravityUserDataDir({
  platform = process.platform,
  env = process.env,
  home = homedir()
} = {}) {
  if (env.ANTIGRAVITY_USER_DATA_DIR) return env.ANTIGRAVITY_USER_DATA_DIR;
  const pathImpl = platform === 'win32' ? win32 : posix;
  if (platform === 'win32') {
    return pathImpl.join(env.APPDATA || pathImpl.join(home, 'AppData', 'Roaming'), 'Antigravity');
  }
  if (platform === 'darwin') {
    return pathImpl.join(home, 'Library', 'Application Support', 'Antigravity');
  }
  return pathImpl.join(env.XDG_CONFIG_HOME || pathImpl.join(home, '.config'), 'Antigravity');
}

export function devToolsPortFile(options = {}) {
  const env = options.env || process.env;
  if (options.portFile || env.ANTIGRAVITY_CDP_PORT_FILE || env.AGY_BROWSER_ACTIVE_PORT_FILE) {
    return options.portFile || env.ANTIGRAVITY_CDP_PORT_FILE || env.AGY_BROWSER_ACTIVE_PORT_FILE;
  }
  const platform = options.platform || process.platform;
  const pathImpl = platform === 'win32' ? win32 : posix;
  return pathImpl.join(antigravityUserDataDir({ ...options, platform, env }), 'DevToolsActivePort');
}

function isLoopbackHttpsPage(target) {
  try {
    const url = new URL(target.url);
    return (
      target.type === 'page' &&
      url.protocol === 'https:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

export function isHubTarget(target) {
  if (!isLoopbackHttpsPage(target)) return false;
  try {
    return HUB_TITLE_RE.test(target.title || '') || HUB_PATH_RE.test(new URL(target.url).pathname);
  } catch {
    return false;
  }
}

export function connectCdp(url, { WebSocketImpl = globalThis.WebSocket } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    if (typeof WebSocketImpl !== 'function') {
      rejectPromise(new Error('WebSocket API unavailable'));
      return;
    }
    const socket = new WebSocketImpl(url);
    const pending = new Map();
    let sequence = 0;
    const listeners = new Set();
    const timeout = setTimeout(() => {
      try {
        socket.close();
      } catch {
        // Ignore close error.
      }
      rejectPromise(new Error('调试接口连接超时'));
    }, 4000);

    const closeAll = () => {
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('调试接口已断开'));
      }
      pending.clear();
    };

    socket.addEventListener('error', () => {
      clearTimeout(timeout);
      rejectPromise(new Error('调试接口不可用'));
    });
    socket.addEventListener('close', closeAll);
    socket.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      const p = pending.get(message.id);
      if (p) {
        clearTimeout(p.timer);
        pending.delete(message.id);
        if (message.error) p.reject(new Error(message.error.message));
        else p.resolve(message.result);
      } else {
        for (const listener of listeners) listener(message);
      }
    });
    socket.addEventListener('open', () => {
      clearTimeout(timeout);
      resolvePromise({
        socket,
        onEvent: (listener) => listeners.add(listener),
        send(method, params = {}) {
          if (socket.readyState !== 1) {
            return Promise.reject(new Error('调试接口已断开'));
          }
          return new Promise((res, rej) => {
            const id = ++sequence;
            const timeoutMs = method === 'Runtime.evaluate' ? 15_000 : 5000;
            const timer = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`${method} 超时`));
            }, timeoutMs);
            pending.set(id, { resolve: res, reject: rej, timer });
            socket.send(JSON.stringify({ id, method, params }));
          });
        }
      });
    });
  });
}

export function computeBuildId(version, scriptText) {
  const hash = createHash('sha256').update(String(scriptText || '')).digest('hex').slice(0, 12);
  return `${String(version || '0.0.0').replace(/^v/i, '')}-${hash}`;
}

export function buildInjectedSource(
  origin,
  {
    version,
    buildId,
    language = 'zh-CN',
    scriptText = readFileSync(NATIVE_UI_PATH, 'utf8')
  } = {}
) {
  const resolvedBuildId = buildId || computeBuildId(version, scriptText);
  return `if(location.origin===${JSON.stringify(origin)} && window===window.top && !(globalThis.__agyCommitPilot?.buildId===${JSON.stringify(resolvedBuildId)} && globalThis.__agyCommitPilot?.active)){
globalThis.__agyCommitPilotBoot=${JSON.stringify({ version, buildId: resolvedBuildId, language })};
${scriptText}
}`;
}

export function startCommitPilotGlobalNotifier({
  pluginRoot = PLUGIN_ROOT,
  dataDir,
  portFile,
  pollIntervalMs = 5000,
  connect = connectCdp,
  fetchImpl = fetch,
  readFileImpl = readFileSync,
  checkStore: providedCheckStore,
  updateManager: providedUpdateManager,
  onRestartRequested
} = {}) {
  const store = new PromptStore(dataDir);
  const resolvedDataDir = store.dataDir;
  const runningVersion = getPluginVersion(pluginRoot);
  const activePortFile = devToolsPortFile({ portFile });
  const readLanguage = () => {
    try {
      return store.getConfig().language === 'en' ? 'en' : 'zh-CN';
    } catch {
      return 'zh-CN';
    }
  };

  let restartTimer = null;
  const scheduleRestartIfDiskUpdated = (delayMs = 20_000) => {
    if (typeof onRestartRequested !== 'function') return;
    if (getPluginVersion(pluginRoot) === runningVersion) return;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (!stopped) onRestartRequested();
    }, delayMs);
    restartTimer.unref?.();
  };

  const checkStore =
    providedCheckStore || createUpdateCheckStore(resolvedDataDir, { pluginRoot });
  const updateManager =
    providedUpdateManager ||
    createUpdateManager({
      pluginRoot,
      dataDir: resolvedDataDir,
      checkStore,
      onCompleted: () => {
        scheduleRestartIfDiskUpdated(20_000);
      }
    });

  const clients = new Map();
  let stopped = false;
  let polling = false;

  const getScriptBundle = (origin) => {
    const scriptText = readFileImpl(NATIVE_UI_PATH, 'utf8');
    const buildId = computeBuildId(runningVersion, scriptText);
    const source = buildInjectedSource(origin, {
      version: runningVersion,
      buildId,
      language: readLanguage(),
      scriptText
    });
    return { buildId, source };
  };

  const handleHostRequest = async (request) => {
    const language = readLanguage();
    if (request.method === 'update.autoCheck') {
      const res = await checkStore.autoCheck({
        force: request.force === true,
        currentVersion: runningVersion
      });
      return { ...res, language };
    }
    if (request.method === 'update.check') {
      const remote = await checkGithubReleaseUpdate(pluginRoot);
      const res = checkStore.recordResult(remote, runningVersion);
      return { ...res, language };
    }
    if (request.method === 'update.dismiss') {
      const res = checkStore.dismiss(
        typeof request.version === 'string' ? request.version : '',
        runningVersion
      );
      return { ...res, language };
    }
    if (request.method === 'update.install') {
      return updateManager.startUpdate({
        expectedVersion: typeof request.version === 'string' ? request.version : ''
      });
    }
    if (request.method === 'update.status') {
      return updateManager.getStatus(runningVersion);
    }
    if (request.method === 'update.ackCompleted') {
      scheduleRestartIfDiskUpdated(300);
      return { ok: true };
    }
    if (request.method === 'theme.sync') {
      saveHostTheme(resolvedDataDir, {
        theme: request.theme,
        variables: request.variables,
        source: 'sidecar'
      });
      return { ok: true };
    }
    throw new Error(`Unsupported method: ${request.method}`);
  };

  const attach = async (target) => {
    const client = await connect(target.webSocketDebuggerUrl);
    const origin = new URL(target.url).origin;
    const frameTree = await client.send('Page.getFrameTree');
    const mainFrame = frameTree?.frameTree?.frame?.id || '';
    const contexts = new Set();

    clients.set(target.id, client);
    client.socket.addEventListener('close', () => {
      if (clients.get(target.id) === client) clients.delete(target.id);
    });

    client.onEvent(async (event) => {
      if (event.method === 'Runtime.executionContextCreated') {
        const ctx = event.params?.context;
        if (ctx && ctx.origin === origin && ctx.auxData?.isDefault && ctx.auxData.frameId === mainFrame) {
          contexts.add(ctx.id);
        }
        return;
      }
      if (event.method === 'Runtime.executionContextDestroyed') {
        contexts.delete(event.params?.executionContextId);
        return;
      }
      if (event.method === 'Runtime.executionContextsCleared') {
        contexts.clear();
        return;
      }
      if (event.method !== 'Runtime.bindingCalled' || event.params?.name !== '__agyCommitPilotHost') {
        return;
      }
      if (!contexts.has(event.params.executionContextId)) return;

      let request;
      try {
        if (String(event.params.payload || '').length > 65_536) return;
        request = JSON.parse(event.params.payload);
      } catch {
        return;
      }
      if (!Number.isInteger(request?.id) || typeof request?.method !== 'string') return;

      let reply;
      try {
        reply = await handleHostRequest(request);
      } catch (err) {
        reply = {
          __rpcError: true,
          error: err instanceof Error ? err.message : String(err)
        };
      }

      try {
        await client.send('Runtime.evaluate', {
          expression: `globalThis.__agyCommitPilotReceive?.(${JSON.stringify(request.id)},${JSON.stringify(reply)})`,
          contextId: event.params.executionContextId
        });
      } catch {
        // Ignore invalidated execution contexts during navigation.
      }
    });

    await client.send('Runtime.enable');
    await client.send('Runtime.addBinding', { name: '__agyCommitPilotHost' });

    const probe = await client.send('Runtime.evaluate', {
      expression: `Boolean(/Antigravity\\//.test(navigator.userAgent||'')||globalThis.electronNative||globalThis.sshRemote||globalThis.createFileRoute)`,
      returnByValue: true
    });
    if (probe?.result?.value === false) {
      client.socket.close();
      clients.delete(target.id);
      return;
    }

    const bundle = getScriptBundle(origin);
    client.origin = origin;
    client.endpoint = target.webSocketDebuggerUrl;
    client.buildId = bundle.buildId;
    await client.send('Page.enable');
    const installed = await client.send('Page.addScriptToEvaluateOnNewDocument', { source: bundle.source });
    client.scriptId = installed?.identifier || '';
    const evalRes = await client.send('Runtime.evaluate', { expression: bundle.source });
    if (evalRes?.exceptionDetails) {
      throw new Error(evalRes.exceptionDetails.text || 'Failed to inject Commit Pilot update notifier');
    }
  };

  const poll = async () => {
    if (stopped || polling) return;
    polling = true;
    try {
      if (
        typeof onRestartRequested === 'function' &&
        getPluginVersion(pluginRoot) !== runningVersion &&
        updateManager.getStatus(runningVersion).status === 'idle'
      ) {
        onRestartRequested();
        return;
      }
      const portRaw = readFileImpl(activePortFile, 'utf8').split('\n')[0];
      const port = Number(portRaw);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return;

      const res = await fetchImpl(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(4000)
      });
      if (res.ok === false) return;
      const targets = await res.json();
      if (!Array.isArray(targets)) return;

      const hubs = targets.filter(
        (t) =>
          isHubTarget(t) ||
          (isLoopbackHttpsPage(t) && clients.get(t.id)?.origin === new URL(t.url).origin)
      );

      for (const target of hubs) {
        let client = clients.get(target.id);
        try {
          if (
            client &&
            (client.origin !== new URL(target.url).origin ||
              client.endpoint !== target.webSocketDebuggerUrl)
          ) {
            client.socket.close();
            clients.delete(target.id);
            client = null;
          }
          if (!client) {
            await attach(target);
          } else {
            const bundle = getScriptBundle(client.origin);
            if (client.buildId !== bundle.buildId) {
              if (client.scriptId) {
                try {
                  await client.send('Page.removeScriptToEvaluateOnNewDocument', {
                    identifier: client.scriptId
                  });
                } catch {
                  // Ignore removal failure.
                }
              }
              const installed = await client.send('Page.addScriptToEvaluateOnNewDocument', {
                source: bundle.source
              });
              client.scriptId = installed?.identifier || '';
              client.buildId = bundle.buildId;
              await client.send('Runtime.evaluate', {
                expression: bundle.source
              });
            } else {
              const checkAlive = await client.send('Runtime.evaluate', {
                expression: `location.origin===${JSON.stringify(client.origin)} && globalThis.__agyCommitPilot?.buildId!==${JSON.stringify(bundle.buildId)} && !globalThis.__agyCommitPilotPending && document.readyState!=='loading'`,
                returnByValue: true
              });
              if (checkAlive?.result?.value === true) {
                await client.send('Runtime.evaluate', {
                  expression: bundle.source
                });
              }
            }
          }
        } catch {
          try {
            clients.get(target.id)?.socket?.close();
          } catch {
            // Ignore close failure.
          }
          clients.delete(target.id);
        }
      }

      const activeIds = new Set(hubs.map((t) => t.id));
      for (const [id, client] of clients) {
        if (!activeIds.has(id)) {
          try {
            client.socket.close();
          } catch {
            // Ignore close failure.
          }
          clients.delete(id);
        }
      }
    } catch {
      // Silently wait if DevToolsActivePort is absent or Antigravity is not exposing CDP.
    } finally {
      polling = false;
    }
  };

  const timer = setInterval(() => {
    void poll();
  }, pollIntervalMs);
  timer.unref?.();
  const initialPoll = poll();

  const stop = async () => {
    stopped = true;
    clearInterval(timer);
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    for (const client of clients.values()) {
      try {
        if (client.scriptId) {
          await client.send('Page.removeScriptToEvaluateOnNewDocument', {
            identifier: client.scriptId
          });
        }
        await client.send('Runtime.evaluate', {
          expression: 'globalThis.__agyCommitPilot?.dispose?.()'
        });
      } catch {
        // Ignore cleanup errors on closing sockets.
      }
      try {
        client.socket.close();
      } catch {
        // Ignore close failure.
      }
    }
    clients.clear();
  };

  stop.ready = initialPoll;
  stop.poll = poll;
  stop.handleHostRequest = handleHostRequest;
  return stop;
}
