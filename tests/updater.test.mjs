import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyGithubReleaseUpdate, checkGithubReleaseUpdate } from '../server/updater.mjs';

function makeInstalledPlugin(root, version = '0.1.0') {
  mkdirSync(join(root, 'server'), { recursive: true });
  mkdirSync(join(root, 'dist'), { recursive: true });
  mkdirSync(join(root, 'node_modules', 'demo-dep'), { recursive: true });
  writeFileSync(join(root, 'plugin.json'), JSON.stringify({ name: 'agy-commit-pilot', version }));
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'agy-commit-pilot',
      version,
      repository: 'https://github.com/example/agy-commit-pilot.git'
    })
  );
  writeFileSync(join(root, 'server', 'index.mjs'), 'console.log("v1");\n');
  writeFileSync(join(root, 'dist', 'app.html'), '<html>v1</html>');
  writeFileSync(join(root, 'node_modules', 'demo-dep', 'index.js'), 'export const dep = 1;\n');
  writeFileSync(
    join(root, '.install-manifest.json'),
    JSON.stringify({ name: 'agy-commit-pilot', version, mode: 'github-release', files: [] })
  );
}

function makeReleaseArchive(workDir, version = '0.2.0') {
  const srcDir = join(workDir, `agy-commit-pilot-v${version}`);
  mkdirSync(join(srcDir, 'server'), { recursive: true });
  mkdirSync(join(srcDir, 'dist'), { recursive: true });
  writeFileSync(join(srcDir, 'plugin.json'), JSON.stringify({ name: 'agy-commit-pilot', version }));
  writeFileSync(
    join(srcDir, 'package.json'),
    JSON.stringify({
      name: 'agy-commit-pilot',
      version,
      repository: 'https://github.com/example/agy-commit-pilot.git'
    })
  );
  writeFileSync(join(srcDir, 'server', 'index.mjs'), 'console.log("v2");\n');
  writeFileSync(join(srcDir, 'dist', 'app.html'), '<html>v2</html>');

  const archivePath = join(workDir, `agy-commit-pilot-v${version}.tar.gz`);
  execFileSync('tar', ['-czf', archivePath, '-C', workDir, `agy-commit-pilot-v${version}`]);
  const buf = readFileSync(archivePath);
  const sha = createHash('sha256').update(buf).digest('hex');
  return { buf, sha };
}

test('checkGithubReleaseUpdate detects newer GitHub Release without git credentials', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-upd-chk-'));
  try {
    const pluginDir = join(dir, 'plugin');
    makeInstalledPlugin(pluginDir, '0.1.0');

    const fakeFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: 'v0.2.0',
        name: 'v0.2.0',
        body: 'Release notes',
        html_url: 'https://github.com/example/agy-commit-pilot/releases/tag/v0.2.0',
        published_at: '2026-11-27T10:00:00Z',
        assets: [
          {
            name: 'agy-commit-pilot-v0.2.0.tar.gz',
            browser_download_url: 'https://downloads.example/agy-commit-pilot-v0.2.0.tar.gz',
            size: 12345
          },
          {
            name: 'agy-commit-pilot-v0.2.0.tar.gz.sha256',
            browser_download_url: 'https://downloads.example/agy-commit-pilot-v0.2.0.tar.gz.sha256',
            size: 90
          }
        ]
      })
    });

    const info = await checkGithubReleaseUpdate(pluginDir, { fetchImpl: fakeFetch });
    assert.equal(info.hasUpdate, true);
    assert.equal(info.canAutoApply, true);
    assert.equal(info.latestVersion, '0.2.0');
    assert.equal(info.channel, 'github-release');
    assert.equal(info.assetName, 'agy-commit-pilot-v0.2.0.tar.gz');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('applyGithubReleaseUpdate verifies sha256, updates atomically, and preserves node_modules', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-upd-app-'));
  try {
    const pluginDir = join(dir, 'plugin');
    const dataDir = join(dir, 'data');
    makeInstalledPlugin(pluginDir, '0.1.0');
    const { buf, sha } = makeReleaseArchive(dir, '0.2.0');

    const releaseJson = {
      tag_name: 'v0.2.0',
      name: 'v0.2.0',
      html_url: 'https://github.com/example/agy-commit-pilot/releases/tag/v0.2.0',
      assets: [
        {
          name: 'agy-commit-pilot-v0.2.0.tar.gz',
          browser_download_url: 'https://downloads.example/bundle.tar.gz',
          size: buf.length
        },
        {
          name: 'agy-commit-pilot-v0.2.0.tar.gz.sha256',
          browser_download_url: 'https://downloads.example/bundle.tar.gz.sha256',
          size: 80
        }
      ]
    };

    const fakeFetch = async (url) => {
      if (url.includes('/releases/latest')) {
        return { ok: true, status: 200, json: async () => releaseJson };
      }
      if (url.endsWith('.sha256')) {
        return { ok: true, status: 200, text: async () => `${sha}  agy-commit-pilot-v0.2.0.tar.gz\n` };
      }
      if (url.endsWith('.tar.gz')) {
        return { ok: true, status: 200, arrayBuffer: async () => buf };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await applyGithubReleaseUpdate(pluginDir, { fetchImpl: fakeFetch, dataDir });
    assert.equal(res.applied, true);
    assert.equal(res.version, '0.2.0');
    assert.match(readFileSync(join(pluginDir, 'dist', 'app.html'), 'utf8'), /v2/);
    assert.ok(existsSync(join(pluginDir, 'node_modules', 'demo-dep', 'index.js')));

    // Verify SHA-256 mismatch aborts and rolls back cleanly without corrupting pluginDir.
    const badFetch = async (url) => {
      if (url.includes('/releases/latest')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ...releaseJson, tag_name: 'v0.3.0' })
        };
      }
      if (url.endsWith('.sha256')) {
        return { ok: true, status: 200, text: async () => `${'0'.repeat(64)}  bad.tar.gz\n` };
      }
      return { ok: true, status: 200, arrayBuffer: async () => buf };
    };

    await assert.rejects(
      () => applyGithubReleaseUpdate(pluginDir, { fetchImpl: badFetch, dataDir }),
      /SHA-256/
    );
    assert.match(readFileSync(join(pluginDir, 'dist', 'app.html'), 'utf8'), /v2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('applyGithubReleaseUpdate falls back to in-place-sync when directory rename throws EBUSY (Windows lock)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-upd-ebusy-'));
  try {
    const pluginDir = join(dir, 'plugin');
    const dataDir = join(dir, 'data');
    makeInstalledPlugin(pluginDir, '0.1.0');
    writeFileSync(join(pluginDir, 'obsolete.txt'), 'stale');
    writeFileSync(
      join(pluginDir, '.install-manifest.json'),
      JSON.stringify({
        name: 'agy-commit-pilot',
        version: '0.1.0',
        mode: 'github-release',
        files: [{ path: 'obsolete.txt', sha256: '0'.repeat(64) }]
      })
    );

    const { buf, sha } = makeReleaseArchive(dir, '0.2.2');
    const releaseJson = {
      tag_name: 'v0.2.2',
      name: 'v0.2.2',
      assets: [
        {
          name: 'agy-commit-pilot-v0.2.2.tar.gz',
          browser_download_url: 'https://downloads.example/bundle.tar.gz',
          size: buf.length
        },
        {
          name: 'agy-commit-pilot-v0.2.2.tar.gz.sha256',
          browser_download_url: 'https://downloads.example/bundle.tar.gz.sha256',
          size: 80
        }
      ]
    };

    const fakeFetch = async (url) => {
      if (url.includes('/releases/latest')) return { ok: true, status: 200, json: async () => releaseJson };
      if (url.endsWith('.sha256')) return { ok: true, status: 200, text: async () => `${sha}  bundle.tar.gz\n` };
      return { ok: true, status: 200, arrayBuffer: async () => buf };
    };

    const ebusyRename = () => {
      const err = new Error('EBUSY: resource busy or locked');
      err.code = 'EBUSY';
      throw err;
    };

    const res = await applyGithubReleaseUpdate(pluginDir, {
      fetchImpl: fakeFetch,
      renameSyncImpl: ebusyRename,
      dataDir
    });
    assert.equal(res.applied, true);
    assert.equal(res.strategy, 'in-place-sync');
    assert.equal(res.version, '0.2.2');
    assert.match(readFileSync(join(pluginDir, 'dist', 'app.html'), 'utf8'), /v2/);
    assert.equal(existsSync(join(pluginDir, 'obsolete.txt')), false);
    assert.ok(existsSync(join(pluginDir, 'node_modules', 'demo-dep', 'index.js')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
