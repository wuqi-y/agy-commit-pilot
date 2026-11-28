import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {
  injectPreloadIntoHtml,
  loadBootstrapCache,
  loadHostTheme,
  sanitizeCssVariables,
  saveBootstrapCache,
  saveHostTheme
} from '../server/preload-cache.mjs';
import {
  buildInjectedSource,
  startCommitPilotGlobalNotifier
} from '../sidecars/bridge/cdp-host.mjs';

test('saveHostTheme persists theme and sanitizes CSS variables', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-theme-'));
  try {
    const clean = sanitizeCssVariables({
      '--color-background-primary': '#1e1e2e',
      '--bad-injection': 'red; } body { display: none',
      'not-a-var': '#fff',
      '--too-script': '</style><script>alert(1)</script>'
    });
    assert.deepEqual(clean, { '--color-background-primary': '#1e1e2e' });

    const saved = saveHostTheme(dir, {
      theme: 'dark',
      source: 'mcp-app',
      variables: {
        '--color-background-primary': '#181825',
        '--color-text-primary': '#cdd6f4',
        '--unsafe': '1px; background:url(x)'
      }
    });
    assert.equal(saved.theme, 'dark');
    assert.equal(saved.source, 'mcp-app');

    // Sidecar sync in the same theme mode must not overwrite exact mcp-app tokens.
    const preserved = saveHostTheme(dir, {
      theme: 'dark',
      source: 'sidecar',
      variables: { '--color-background-primary': '#000000' }
    });
    assert.equal(preserved.variables['--color-background-primary'], '#181825');
    assert.equal(preserved.variables['--color-text-primary'], '#cdd6f4');

    // Switching theme mode (dark -> light) updates even from sidecar.
    const switched = saveHostTheme(dir, {
      theme: 'light',
      source: 'sidecar',
      variables: { '--color-background-primary': '#ffffff' }
    });
    assert.equal(switched.theme, 'light');
    assert.equal(switched.variables['--color-background-primary'], '#ffffff');

    const loaded = loadHostTheme(dir);
    assert.equal(loaded.theme, 'light');
    assert.deepEqual(loaded.variables, {
      '--color-background-primary': '#ffffff'
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('saveBootstrapCache persists compact snapshot and trims excessive history', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-boot-cache-'));
  try {
    const history = Array.from({ length: 65 }, (_, i) => ({
      id: `id-${i}`,
      repoPath: '/repo',
      branch: 'main',
      engine: 'app-ls',
      engineLabel: 'App LS',
      model: 'flash',
      message: `feat: item ${i}`,
      createdAt: '2026-11-28T00:00:00Z'
    }));

    saveBootstrapCache(dir, {
      version: '0.2.2',
      config: { engineMode: 'auto', model: 'flash', language: 'zh-CN', history },
      presets: [{ id: 'zh-detailed', name: 'Default', description: 'desc', language: 'zh-CN', template: '{{diff}}' }],
      projects: [{ path: '/repo', repoRoot: '/repo', name: 'repo', source: 'workspace', isCurrent: true, isGitRepo: true }],
      repos: ['/repo'],
      activeRepo: '/repo',
      repoState: { repoRoot: '/repo', branch: 'main', ahead: 0, behind: 0, hasHead: true, headSha: 'abc', headSubject: 'init', recentCommits: [], staged: [], unstaged: [], untracked: [] },
      repoError: 'transient error should not persist',
      engineAvailability: { appLsAvailable: true, appLsSource: 'sidecar', agyCliAvailable: false, agyBinPath: null },
      updateInfo: { currentVersion: '0.2.2', sourceVersion: null, mode: 'copy', sourceRoot: '', hasUpdate: false, reason: '' }
    });

    const loaded = loadBootstrapCache(dir);
    assert.equal(loaded.activeRepo, '/repo');
    assert.equal(loaded.repoError, null);
    assert.equal(loaded.config.history.length, 40);
    assert.ok(loaded.savedAt > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('injectPreloadIntoHtml injects theme attributes, CSS variables, and safe inline bootstrap JSON', () => {
  const rawHtml = '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8" /><style id="cp-boot-style">body{}</style><script type="module">/*app*/</script></head><body><div id="root"></div></body></html>';
  const injected = injectPreloadIntoHtml(rawHtml, {
    hostTheme: {
      theme: 'dark',
      variables: {
        '--color-background-primary': '#111215',
        '--color-text-primary': '#f4f4f5'
      }
    },
    bootstrapPayload: {
      version: '0.2.2',
      presets: [],
      config: { customPrompt: '</script><script>alert(1)</script>' }
    }
  });

  assert.match(injected, /<html lang="zh-CN" data-theme="dark" style="color-scheme:dark;background:#111215">/);
  assert.match(injected, /<style id="cp-preload-theme">:root\{--color-background-primary:#111215;--color-text-primary:#f4f4f5\}<\/style>/);
  const preloadStylePos = injected.indexOf('<style id="cp-preload-theme">');
  const preloadScriptPos = injected.indexOf('<script id="cp-preload-bootstrap">');
  const bootStylePos = injected.indexOf('<style id="cp-boot-style">');
  const moduleScriptPos = injected.indexOf('<script type="module">');
  assert.ok(preloadStylePos > 0 && preloadStylePos < bootStylePos);
  assert.ok(preloadScriptPos > preloadStylePos && preloadScriptPos < moduleScriptPos);
  assert.ok(!injected.includes('</script><script>alert(1)'));
  assert.ok(injected.includes('\\u003c/script\\u003e\\u003cscript\\u003ealert(1)'));

  const scriptMatch = injected.match(/<script id="cp-preload-bootstrap">([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch);
  const sandbox = { window: {} };
  vm.runInNewContext(scriptMatch[1], sandbox);
  assert.equal(sandbox.window.__CP_INITIAL_BOOTSTRAP__.version, '0.2.2');
  assert.equal(
    sandbox.window.__CP_INITIAL_BOOTSTRAP__.config.customPrompt,
    '</script><script>alert(1)</script>'
  );
});

test('cdp-host handles theme.sync RPC and native-ui emits theme.sync immediately on boot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-theme-rpc-'));
  const pluginDir = join(dir, 'plugin');
  const dataDir = join(dir, 'data');
  mkdirSync(pluginDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(pluginDir, 'plugin.json'), JSON.stringify({ name: 'agy-commit-pilot', version: '0.2.2' }));
  writeFileSync(join(pluginDir, 'package.json'), JSON.stringify({ name: 'agy-commit-pilot', version: '0.2.2' }));

  const stop = startCommitPilotGlobalNotifier({
    pluginRoot: pluginDir,
    dataDir,
    portFile: join(dir, 'nonexistent-port'),
    pollIntervalMs: 60_000
  });

  try {
    const rpcRes = await stop.handleHostRequest({
      id: 1,
      method: 'theme.sync',
      theme: 'dark',
      variables: { '--color-background-primary': '#14151a' }
    });
    assert.deepEqual(rpcRes, { ok: true });
    const persisted = loadHostTheme(dataDir);
    assert.equal(persisted.theme, 'dark');
    assert.equal(persisted.variables['--color-background-primary'], '#14151a');

    // Verify native-ui.js emits theme.sync right on initialization and mounts dark iframe anti-flash CSS.
    const nativeUiCode = readFileSync(new URL('../sidecars/bridge/native-ui.js', import.meta.url), 'utf8');
    const calls = [];
    const headNodes = [];
    const ctx = {
      document: {
        readyState: 'complete',
        documentElement: {
          lang: 'zh-CN',
          classList: { contains: (cls) => cls === 'dark' },
          dataset: {}
        },
        head: {
          append(node) {
            headNodes.push(node);
          }
        },
        body: { append() {} },
        createElement: () => ({
          setAttribute() {},
          addEventListener() {},
          append() {},
          remove() {
            this.removed = true;
          },
          style: {},
          dataset: {}
        }),
        querySelectorAll: () => [],
        addEventListener() {},
        removeEventListener() {}
      },
      getComputedStyle: () => ({
        backgroundColor: 'rgb(17, 18, 21)',
        getPropertyValue: (name) => (name === '--background' ? '#111215' : name === '--foreground' ? '#f4f4f5' : '')
      }),
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      __agyCommitPilotBoot: { version: '0.2.2', language: 'zh-CN' },
      __agyCommitPilotHost(raw) {
        const req = JSON.parse(raw);
        calls.push(req);
        ctx.__agyCommitPilotReceive(req.id, { ok: true });
      }
    };
    ctx.globalThis = ctx;

    vm.runInNewContext(nativeUiCode, ctx);
    const themeCall = calls.find((c) => c.method === 'theme.sync');
    assert.ok(themeCall);
    assert.equal(themeCall.theme, 'dark');
    assert.equal(themeCall.variables['--color-background-primary'], '#111215');
    const iframeStyle = headNodes.find((n) => n.dataset?.agyCommitPilotIframeStyle === 'true');
    assert.ok(iframeStyle);
    assert.match(iframeStyle.textContent, /background-color:\s*var\(--background/);
    assert.match(iframeStyle.textContent, /data-cp-iframe-ready="true"/);
    ctx.__agyCommitPilot.dispose();
    assert.equal(iframeStyle.removed, true);
  } finally {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildInjectedSource changes buildId on script update and native-ui reveals iframes cleanly', async () => {
  const srcA = buildInjectedSource('https://127.0.0.1:1234', {
    version: '0.2.2',
    language: 'zh-CN',
    scriptText: 'console.log("a");'
  });
  const srcB = buildInjectedSource('https://127.0.0.1:1234', {
    version: '0.2.2',
    language: 'zh-CN',
    scriptText: 'console.log("b");'
  });
  const bootA = JSON.parse(srcA.match(/__agyCommitPilotBoot=([^;]+);/)[1]);
  const bootB = JSON.parse(srcB.match(/__agyCommitPilotBoot=([^;]+);/)[1]);
  assert.ok(bootA.buildId.startsWith('0.2.2-'));
  assert.notEqual(bootA.buildId, bootB.buildId);

  const nativeUiCode = readFileSync(new URL('../sidecars/bridge/native-ui.js', import.meta.url), 'utf8');
  const observers = [];
  const winListeners = new Map();

  function makeIframe({ src = '', srcdoc = '', contentWindow = {} } = {}) {
    const listeners = new Map();
    const attrs = { src, srcdoc };
    return {
      tagName: 'IFRAME',
      dataset: {},
      contentWindow,
      getAttribute: (name) => attrs[name] || '',
      setAttribute: (name, val) => {
        attrs[name] = val;
      },
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      removeEventListener: (ev, fn) => {
        const list = listeners.get(ev) || [];
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatch(ev) {
        for (const fn of [...(listeners.get(ev) || [])]) fn({});
      }
    };
  }

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.disconnected = false;
      observers.push(this);
    }
    observe(target) {
      this.target = target;
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger(records) {
      if (!this.disconnected) this.cb(records);
    }
  }

  const existingIframe = makeIframe({ src: 'https://existing.local/' });
  const headNodes = [];
  const ctx = {
    MutationObserver: MockMutationObserver,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    document: {
      readyState: 'complete',
      documentElement: {
        lang: 'zh-CN',
        classList: { contains: (cls) => cls === 'dark' },
        dataset: {}
      },
      head: {
        append: (node) => headNodes.push(node)
      },
      body: { append() {} },
      createElement: () => ({
        setAttribute() {},
        addEventListener() {},
        append() {},
        remove() {
          this.removed = true;
        },
        style: {},
        dataset: {}
      }),
      querySelectorAll: (sel) => (sel === 'iframe' ? [existingIframe] : []),
      addEventListener() {},
      removeEventListener() {}
    },
    addEventListener(ev, fn) {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      const list = winListeners.get(ev) || [];
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    getComputedStyle: () => ({
      backgroundColor: 'rgb(17, 18, 21)',
      getPropertyValue: () => ''
    }),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    __agyCommitPilotBoot: { version: '0.2.2', buildId: '0.2.2-test123', language: 'zh-CN' },
    __agyCommitPilotHost(raw) {
      const req = JSON.parse(raw);
      ctx.__agyCommitPilotReceive(req.id, { ok: true });
    }
  };
  ctx.globalThis = ctx;

  vm.runInNewContext(nativeUiCode, ctx);

  // Pre-existing iframe is marked ready immediately.
  assert.equal(existingIframe.dataset.cpIframeReady, 'true');

  const iframeObserver = observers.find((o) => o.target === ctx.document.body && o.cb.length === 1);
  assert.ok(iframeObserver);

  // 1. Newly added Antigravity MCP App shim iframe must stay hidden on load #1 (shim.html),
  //    and reveal immediately upon cp-first-paint-ready message.
  const mcpWin = {};
  const mcpIframe = makeIframe({
    src: 'https://demo.scf.usercontent.goog/antigravity-mcp-app/shim.html?origin=https%3A%2F%2F127.0.0.1%3A1234',
    contentWindow: mcpWin
  });
  iframeObserver.trigger([{ target: ctx.document.body, addedNodes: [mcpIframe] }]);
  mcpIframe.dispatch('load');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(mcpIframe.dataset.cpIframeReady, undefined);

  for (const fn of [...(winListeners.get('message') || [])]) {
    fn({ source: mcpWin, data: { type: 'cp-first-paint-ready' } });
  }
  assert.equal(mcpIframe.dataset.cpIframeReady, 'true');

  // 2. If cp-first-paint-ready is absent, shim iframe reveals after load #2 (blob navigation).
  const mcpIframe2 = makeIframe({
    src: 'https://demo2.scf.usercontent.goog/antigravity-mcp-app/shim.html'
  });
  iframeObserver.trigger([{ target: ctx.document.body, addedNodes: [mcpIframe2] }]);
  mcpIframe2.dispatch('load');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(mcpIframe2.dataset.cpIframeReady, undefined);
  mcpIframe2.dispatch('load');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(mcpIframe2.dataset.cpIframeReady, 'true');

  // 3. about:blank iframe stays hidden on blank load, then reveals on real src load.
  const blankIframe = makeIframe({ src: 'about:blank' });
  iframeObserver.trigger([{ target: ctx.document.body, addedNodes: [blankIframe] }]);
  blankIframe.dispatch('load');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(blankIframe.dataset.cpIframeReady, undefined);

  blankIframe.setAttribute('src', 'https://mcp.local/real');
  blankIframe.dispatch('load');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(blankIframe.dataset.cpIframeReady, 'true');

  ctx.__agyCommitPilot.dispose();
  assert.equal((winListeners.get('message') || []).length, 0);
  assert.equal(iframeObserver.disconnected, true);
});
