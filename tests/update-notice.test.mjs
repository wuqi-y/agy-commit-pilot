import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { createUpdateCheckStore, createUpdateManager } from '../server/update-notice.mjs';
import {
  buildInjectedSource,
  devToolsPortFile,
  isHubTarget,
  startCommitPilotGlobalNotifier
} from '../sidecars/bridge/cdp-host.mjs';

function createTempPlugin(version = '0.2.2') {
  const dir = mkdtempSync(join(tmpdir(), 'cp-notice-'));
  const pluginDir = join(dir, 'plugin');
  const dataDir = join(dir, 'data');
  mkdirSync(pluginDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(pluginDir, 'plugin.json'), JSON.stringify({ name: 'agy-commit-pilot', version }));
  writeFileSync(join(pluginDir, 'package.json'), JSON.stringify({ name: 'agy-commit-pilot', version }));
  return { dir, pluginDir, dataDir };
}

test('createUpdateCheckStore caches remote check within TTL, persists dismiss, and clears dismiss on upgrade', async () => {
  const { dir, pluginDir, dataDir } = createTempPlugin('0.2.2');
  try {
    let nowMs = 1_000_000;
    let remoteCalls = 0;
    let remoteResult = {
      currentVersion: '0.2.2',
      latestVersion: '0.3.0',
      sourceVersion: '0.3.0',
      repository: 'wuqi-y/agy-commit-pilot',
      channel: 'github-release',
      mode: 'github-release',
      releaseTag: 'v0.3.0',
      releaseName: 'v0.3.0',
      releaseNotes: '## What\'s Changed\n- Fix global update prompt stacking\n- Improve diff viewer',
      releaseUrl: 'https://github.com/wuqi-y/agy-commit-pilot/releases/tag/v0.3.0',
      publishedAt: '2026-11-28T01:00:00Z',
      assetName: 'agy-commit-pilot-v0.3.0.tar.gz',
      assetSize: 123456,
      hasUpdate: true,
      canAutoApply: true,
      reason: '发现 GitHub 新版本 v0.3.0，支持一键在线更新'
    };

    const store = createUpdateCheckStore(dataDir, {
      pluginRoot: pluginDir,
      now: () => nowMs,
      ttlMs: 60_000,
      checkLocal: () => ({ hasUpdate: false, currentVersion: '0.2.2', mode: 'github-release' }),
      checkRemote: async () => {
        remoteCalls++;
        return remoteResult;
      }
    });

    const first = await store.autoCheck();
    assert.equal(remoteCalls, 1);
    assert.equal(first.status, 'available');
    assert.equal(first.version, '0.3.0');
    assert.equal(first.canInstall, true);
    assert.equal(first.cached, false);

    // Within TTL: uses cached result without hitting remote again.
    nowMs += 30_000;
    const second = await store.autoCheck();
    assert.equal(remoteCalls, 1);
    assert.equal(second.cached, true);
    assert.equal(second.version, '0.3.0');

    // Force check bypasses TTL.
    const forced = await store.autoCheck({ force: true });
    assert.equal(remoteCalls, 2);
    assert.equal(forced.cached, false);

    // Dismiss persists across new store instance.
    const dismissed = store.dismiss('v0.3.0', '0.2.2');
    assert.equal(dismissed.dismissedVersion, '0.3.0');
    assert.ok(existsSync(join(dataDir, 'update-check.json')));

    const reloadedStore = createUpdateCheckStore(dataDir, { pluginRoot: pluginDir });
    const snap = reloadedStore.snapshot('0.2.2');
    assert.equal(snap.dismissedVersion, '0.3.0');
    assert.equal(snap.hasUpdate, true);

    // Once running version catches up to 0.3.0, update & dismiss clear automatically.
    const upgradedSnap = reloadedStore.snapshot('0.3.0');
    assert.equal(upgradedSnap.hasUpdate, false);
    assert.equal(upgradedSnap.status, 'current');
    assert.equal(upgradedSnap.dismissedVersion, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createUpdateCheckStore retains cached update on transient remote errors', async () => {
  const { dir, pluginDir, dataDir } = createTempPlugin('0.2.2');
  try {
    let nowMs = 1_000_000;
    let shouldFail = false;

    const store = createUpdateCheckStore(dataDir, {
      pluginRoot: pluginDir,
      now: () => nowMs,
      ttlMs: 10_000,
      checkLocal: () => ({ hasUpdate: false, currentVersion: '0.2.2', mode: 'github-release' }),
      checkRemote: async () => {
        if (shouldFail) {
          return { hasUpdate: false, error: 'GitHub API HTTP 403: rate limit exceeded' };
        }
        return {
          currentVersion: '0.2.2',
          latestVersion: '0.3.0',
          channel: 'github-release',
          mode: 'github-release',
          hasUpdate: true,
          canAutoApply: true,
          releaseNotes: '- Important fix'
        };
      }
    });

    await store.autoCheck();
    shouldFail = true;
    nowMs += 20_000;
    const afterError = await store.autoCheck();
    assert.equal(afterError.hasUpdate, true);
    assert.equal(afterError.version, '0.3.0');
    assert.match(afterError.error, /403/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createUpdateManager tracks progress stages and completion cleanly', async () => {
  const { dir, pluginDir, dataDir } = createTempPlugin('0.2.2');
  try {
    const checkStore = createUpdateCheckStore(dataDir, { pluginRoot: pluginDir });
    const stages = [];
    let finishApply;
    const applyGate = new Promise((resolve) => {
      finishApply = resolve;
    });

    const manager = createUpdateManager({
      pluginRoot: pluginDir,
      dataDir,
      checkStore,
      applyUpdate: async (_root, { onProgress }) => {
        await Promise.resolve();
        onProgress?.({ status: 'preparing', version: '0.3.0' });
        stages.push(manager.getStatus('0.2.2').status);
        onProgress?.({ status: 'downloading', version: '0.3.0' });
        stages.push(manager.getStatus('0.2.2').status);
        onProgress?.({ status: 'verifying', version: '0.3.0' });
        stages.push(manager.getStatus('0.2.2').status);
        onProgress?.({ status: 'installing', version: '0.3.0' });
        stages.push(manager.getStatus('0.2.2').status);
        await applyGate;
        return {
          applied: true,
          version: '0.3.0',
          updateInfo: {
            currentVersion: '0.3.0',
            latestVersion: '0.3.0',
            hasUpdate: false,
            canAutoApply: false
          }
        };
      }
    });

    const initial = await manager.startUpdate({ expectedVersion: '0.3.0' });
    assert.equal(initial.status, 'preparing');

    // Concurrent call returns current in-flight state.
    const dup = await manager.startUpdate({ expectedVersion: '0.3.0' });
    assert.ok(['preparing', 'downloading', 'verifying', 'installing'].includes(dup.status));

    finishApply();
    await new Promise((r) => setTimeout(r, 20));

    assert.deepEqual(stages, ['preparing', 'downloading', 'verifying', 'installing']);
    const done = manager.getStatus('0.2.2');
    assert.equal(done.status, 'completed');
    assert.equal(done.version, '0.3.0');

    // Once running process restarts at 0.3.0, getStatus clears to idle.
    assert.equal(manager.getStatus('0.3.0').status, 'idle');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('devToolsPortFile and isHubTarget resolve cross-platform Antigravity targets', () => {
  assert.equal(
    devToolsPortFile({ platform: 'darwin', env: {}, home: '/Users/alice' }),
    '/Users/alice/Library/Application Support/Antigravity/DevToolsActivePort'
  );
  assert.equal(
    devToolsPortFile({ platform: 'win32', env: { APPDATA: 'C:\\Users\\alice\\AppData\\Roaming' }, home: 'C:\\Users\\alice' }),
    'C:\\Users\\alice\\AppData\\Roaming\\Antigravity\\DevToolsActivePort'
  );
  assert.equal(
    devToolsPortFile({ platform: 'linux', env: { XDG_CONFIG_HOME: '/home/alice/.cfg' }, home: '/home/alice' }),
    '/home/alice/.cfg/Antigravity/DevToolsActivePort'
  );

  assert.equal(
    isHubTarget({ type: 'page', url: 'https://127.0.0.1:41234/c/abc-123', title: 'my-proj - Antigravity' }),
    true
  );
  assert.equal(
    isHubTarget({ type: 'page', url: 'https://example.com/c/abc-123', title: 'Antigravity' }),
    false
  );
  assert.equal(
    isHubTarget({ type: 'iframe', url: 'https://127.0.0.1:41234/c/abc-123', title: 'Antigravity' }),
    false
  );
});

test('buildInjectedSource produces syntactically valid JS and renders update banner in mock DOM', () => {
  const source = buildInjectedSource('https://127.0.0.1:1234', {
    version: '0.2.2',
    language: 'zh-CN'
  });
  assert.doesNotThrow(() => new vm.Script(source));

  // Verify native-ui.js itself renders the global banner with expected actions and stacking.
  const nativeUiCode = readFileSync(new URL('../sidecars/bridge/native-ui.js', import.meta.url), 'utf8');
  const appended = [];
  const existingPowertoolsBanner = {
    isConnected: true,
    getBoundingClientRect: () => ({ top: 680, height: 102, width: 368 })
  };

  function makeElement(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      dataset: {},
      style: {},
      children: [],
      isConnected: true,
      textContent: '',
      type: '',
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'style') {
          for (const part of String(v).split(';')) {
            const idx = part.indexOf(':');
            if (idx > 0) el.style[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
          }
        }
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      click() {
        for (const fn of listeners.get('click') || []) fn({ stopPropagation() {} });
      },
      append(...nodes) {
        el.children.push(...nodes);
      },
      remove() {
        el.isConnected = false;
        const idx = appended.indexOf(el);
        if (idx >= 0) appended.splice(idx, 1);
      }
    };
    return el;
  }

  const hostRequests = [];
  const doc = {
    readyState: 'complete',
    documentElement: { lang: 'zh-CN' },
    head: {},
    body: {
      append(node) {
        appended.push(node);
      }
    },
    createElement: makeElement,
    querySelectorAll(sel) {
      if (sel.includes('agy-update-prompt-banner')) return [existingPowertoolsBanner];
      return [];
    },
    addEventListener() {},
    removeEventListener() {}
  };

  const ctx = {
    document: doc,
    innerHeight: 800,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    __agyCommitPilotBoot: { version: '0.2.2', language: 'zh-CN' },
    __agyCommitPilotHost(raw) {
      const req = JSON.parse(raw);
      hostRequests.push(req);
      let reply;
      if (req.method === 'update.autoCheck') {
        reply = {
          status: 'available',
          currentVersion: '0.2.2',
          version: '0.3.0',
          latestVersion: '0.3.0',
          releaseNotes: '- Add global update notification card\n- Improve diff rendering',
          releaseUrl: 'https://github.com/wuqi-y/agy-commit-pilot/releases/tag/v0.3.0',
          hasUpdate: true,
          canInstall: true,
          canAutoApply: true,
          language: 'zh-CN'
        };
      } else if (req.method === 'update.dismiss') {
        reply = { status: 'available', version: '0.3.0', dismissedVersion: '0.3.0', hasUpdate: true };
      } else {
        reply = { status: 'idle' };
      }
      ctx.__agyCommitPilotReceive(req.id, reply);
    }
  };
  ctx.globalThis = ctx;

  vm.runInNewContext(nativeUiCode, ctx);

  // Trigger immediate check without waiting 4.5s startup timer.
  return ctx.__agyCommitPilot.checkForUpdate({ force: true }).then(() => {
    assert.equal(appended.length, 1);
    const banner = appended[0];
    assert.equal(banner.dataset.testid, 'cp-update-prompt-banner');
    // Stacked cleanly above the existing Powertools banner (800 - 680 + 10 = 130px).
    assert.equal(banner.style.bottom, '130px');

    const flatText = [];
    const walk = (n) => {
      if (n.textContent) flatText.push(n.textContent);
      for (const c of n.children || []) walk(c);
    };
    walk(banner);
    const combined = flatText.join(' | ');
    assert.match(combined, /发现 Commit Pilot 新版本/);
    assert.match(combined, /v0\.2\.2 -> v0\.3\.0/);
    assert.match(combined, /Add global update notification card/);
    assert.match(combined, /忽略此版本/);
    assert.match(combined, /更新说明/);
    assert.match(combined, /立即更新/);

    // Clicking "更新说明" opens the in-page release notes modal.
    const findByTestId = (n, id) => {
      if (n.dataset?.testid === id) return n;
      for (const c of n.children || []) {
        const hit = findByTestId(c, id);
        if (hit) return hit;
      }
      return null;
    };
    const notesBtn = findByTestId(banner, 'cp-update-banner-notes');
    assert.ok(notesBtn);
    notesBtn.click();
    assert.equal(appended.length, 2);
    assert.equal(appended[1].dataset.testid, 'cp-update-notes-modal');

    // Clicking "忽略此版本" calls update.dismiss and removes banner.
    const dismissBtn = findByTestId(banner, 'cp-update-banner-dismiss');
    assert.ok(dismissBtn);
    dismissBtn.click();
    assert.ok(hostRequests.some((r) => r.method === 'update.dismiss' && r.version === '0.3.0'));

    ctx.__agyCommitPilot.dispose();
  });
});

test('startCommitPilotGlobalNotifier attaches via CDP, serves RPC, and cleans up on stop', async () => {
  const { dir, pluginDir, dataDir } = createTempPlugin('0.2.2');
  const portFile = join(dir, 'DevToolsActivePort');
  writeFileSync(portFile, '45678\n/devtools/browser/test\n');

  const server = createServer((req, res) => {
    if (req.url === '/json/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            id: 'page-1',
            type: 'page',
            url: 'https://127.0.0.1:45678/c/conv-1',
            title: 'repo - Antigravity',
            webSocketDebuggerUrl: 'ws://127.0.0.1:45678/devtools/page/1'
          }
        ])
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const cdpCalls = [];
  let eventListener = null;
  const fakeSocket = {
    closed: false,
    addEventListener() {},
    close() {
      this.closed = true;
    }
  };
  const fakeClient = {
    socket: fakeSocket,
    onEvent(fn) {
      eventListener = fn;
    },
    async send(method, params) {
      cdpCalls.push({ method, params });
      if (method === 'Page.getFrameTree') {
        return { frameTree: { frame: { id: 'main-frame' } } };
      }
      if (method === 'Runtime.evaluate' && params.returnByValue) {
        return { result: { value: true } };
      }
      if (method === 'Page.addScriptToEvaluateOnNewDocument') {
        return { identifier: 'script-1' };
      }
      return {};
    }
  };

  try {
    const checkStore = createUpdateCheckStore(dataDir, {
      pluginRoot: pluginDir,
      checkLocal: () => ({ hasUpdate: false }),
      checkRemote: async () => ({
        currentVersion: '0.2.2',
        latestVersion: '0.3.0',
        channel: 'github-release',
        mode: 'github-release',
        hasUpdate: true,
        canAutoApply: true,
        releaseNotes: '- Release note item'
      })
    });

    const stop = startCommitPilotGlobalNotifier({
      pluginRoot: pluginDir,
      dataDir,
      portFile,
      pollIntervalMs: 60_000,
      fetchImpl: (url, opts) => fetch(url.replace('http://127.0.0.1:45678', baseUrl), opts),
      connect: async () => fakeClient,
      checkStore
    });

    await stop.ready;

    assert.ok(cdpCalls.some((c) => c.method === 'Runtime.addBinding' && c.params.name === '__agyCommitPilotHost'));
    assert.ok(cdpCalls.some((c) => c.method === 'Page.addScriptToEvaluateOnNewDocument'));

    // Simulate execution context creation and host RPC call from page.
    await eventListener({
      method: 'Runtime.executionContextCreated',
      params: {
        context: {
          id: 42,
          origin: 'https://127.0.0.1:45678',
          auxData: { isDefault: true, frameId: 'main-frame' }
        }
      }
    });

    await eventListener({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agyCommitPilotHost',
        executionContextId: 42,
        payload: JSON.stringify({ id: 7, method: 'update.autoCheck', force: true })
      }
    });

    const rpcReplyCall = cdpCalls.find(
      (c) =>
        c.method === 'Runtime.evaluate' &&
        typeof c.params?.expression === 'string' &&
        c.params.expression.includes('__agyCommitPilotReceive?.(7,')
    );
    assert.ok(rpcReplyCall);
    assert.match(rpcReplyCall.params.expression, /"version":"0\.3\.0"/);

    await stop();
    assert.ok(cdpCalls.some((c) => c.method === 'Page.removeScriptToEvaluateOnNewDocument'));
    assert.ok(
      cdpCalls.some(
        (c) => c.method === 'Runtime.evaluate' && c.params?.expression === 'globalThis.__agyCommitPilot?.dispose?.()'
      )
    );
    assert.equal(fakeSocket.closed, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
