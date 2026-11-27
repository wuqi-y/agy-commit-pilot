import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PromptStore } from '../server/prompt-store.mjs';
import { installPlugin } from '../scripts/install.mjs';
import { uninstallPlugin } from '../scripts/uninstall.mjs';

test('installer installs atomically, preserves PromptStore config across update & uninstall', async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'cp-home-'));
  const fakeSource = mkdtempSync(join(tmpdir(), 'cp-src-'));
  try {
    mkdirSync(join(fakeSource, 'dist'), { recursive: true });
    mkdirSync(join(fakeSource, 'server'), { recursive: true });
    writeFileSync(join(fakeSource, 'plugin.json'), JSON.stringify({ name: 'agy-commit-pilot', version: '0.1.0' }));
    writeFileSync(join(fakeSource, 'mcp_config.json'), JSON.stringify({ mcpServers: {} }));
    writeFileSync(join(fakeSource, 'package.json'), JSON.stringify({ name: 'agy-commit-pilot', version: '0.1.0' }));
    writeFileSync(join(fakeSource, 'dist', 'app.html'), '<html><body>v1</body></html>');
    writeFileSync(join(fakeSource, 'server', 'index.mjs'), 'console.log("ok");\n');

    const res1 = await installPlugin({ source: fakeSource, home: fakeHome });
    assert.equal(res1.ok, true);
    assert.equal(res1.version, '0.1.0');
    assert.ok(existsSync(join(res1.destination, '.install-manifest.json')));

    const store = new PromptStore(res1.dataDir);
    store.saveConfig({ activePresetId: 'custom', customPrompt: 'my custom prompt {{diff}}' });

    // Upgrade source to 0.2.0 and reinstall
    writeFileSync(join(fakeSource, 'package.json'), JSON.stringify({ name: 'agy-commit-pilot', version: '0.2.0' }));
    writeFileSync(join(fakeSource, 'dist', 'app.html'), '<html><body>v2</body></html>');
    const res2 = await installPlugin({ source: fakeSource, home: fakeHome });
    assert.equal(res2.version, '0.2.0');
    assert.match(readFileSync(join(res2.destination, 'dist', 'app.html'), 'utf8'), /v2/);

    // Custom prompt must survive update
    assert.equal(store.getConfig().customPrompt, 'my custom prompt {{diff}}');

    // Uninstall keeping config
    const un = uninstallPlugin({ home: fakeHome, keepConfig: true });
    assert.equal(un.removedPlugin, true);
    assert.equal(un.removedData, false);
    assert.equal(store.getConfig().customPrompt, 'my custom prompt {{diff}}');
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
    rmSync(fakeSource, { recursive: true, force: true });
  }
});
