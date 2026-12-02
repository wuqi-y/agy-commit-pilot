import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  applyGithubReleaseUpdate,
  checkGithubReleaseUpdate,
  clearGithubReleaseCache
} from '../server/updater.mjs';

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

test('checkGithubReleaseUpdate falls back to web redirect on API 403 rate limit and honors cooldown', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-upd-fallback-'));
  clearGithubReleaseCache();
  try {
    const pluginDir = join(dir, 'plugin');
    makeInstalledPlugin(pluginDir, '0.1.0');

    const calls = [];
    const fakeFetch = async (url, init = {}) => {
      calls.push({ url, method: init.method || 'GET' });
      if (url === 'https://api.github.com/repos/example/agy-commit-pilot/releases/latest') {
        return {
          ok: false,
          status: 403,
          headers: new Headers({ 'x-ratelimit-remaining': '0' }),
          text: async () => '{"message":"API rate limit exceeded for 31.58.133.188"}'
        };
      }
      if (url === 'https://github.com/example/agy-commit-pilot/releases/latest') {
        assert.equal(init.redirect, 'manual');
        return {
          ok: false,
          status: 302,
          headers: new Headers({
            location: 'https://github.com/example/agy-commit-pilot/releases/tag/v0.2.5'
          })
        };
      }
      if (
        init.method === 'HEAD' &&
        url === 'https://github.com/example/agy-commit-pilot/releases/download/v0.2.5/agy-commit-pilot-v0.2.5.tar.gz'
      ) {
        assert.equal(init.redirect, 'manual');
        return { ok: false, status: 302 };
      }
      if (
        init.method === 'HEAD' &&
        url ===
          'https://github.com/example/agy-commit-pilot/releases/download/v0.2.5/agy-commit-pilot-v0.2.5.tar.gz.sha256'
      ) {
        assert.equal(init.redirect, 'manual');
        return { ok: false, status: 302 };
      }
      throw new Error(`Unexpected request: ${init.method || 'GET'} ${url}`);
    };

    const info = await checkGithubReleaseUpdate(pluginDir, { fetchImpl: fakeFetch });
    assert.equal(info.hasUpdate, true);
    assert.equal(info.canAutoApply, true);
    assert.equal(info.latestVersion, '0.2.5');
    assert.equal(info.releaseTag, 'v0.2.5');
    assert.equal(info.assetName, 'agy-commit-pilot-v0.2.5.tar.gz');
    assert.equal(
      info.assetUrl,
      'https://github.com/example/agy-commit-pilot/releases/download/v0.2.5/agy-commit-pilot-v0.2.5.tar.gz'
    );
    assert.equal(
      info.sha256Url,
      'https://github.com/example/agy-commit-pilot/releases/download/v0.2.5/agy-commit-pilot-v0.2.5.tar.gz.sha256'
    );
    assert.equal(info.error, undefined);
    assert.equal(calls.filter((c) => c.url.includes('api.github.com')).length, 1);

    // Subsequent unauthenticated check during cooldown skips api.github.com and uses web redirect directly.
    calls.length = 0;
    const secondInfo = await checkGithubReleaseUpdate(pluginDir, { fetchImpl: fakeFetch });
    assert.equal(secondInfo.hasUpdate, true);
    assert.equal(secondInfo.latestVersion, '0.2.5');
    assert.equal(calls.filter((c) => c.url.includes('api.github.com')).length, 0);
  } finally {
    clearGithubReleaseCache();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('checkGithubReleaseUpdate handles missing tarball on web fallback and friendly error when both fail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-upd-fallback-err-'));
  clearGithubReleaseCache();
  try {
    const pluginDir = join(dir, 'plugin');
    makeInstalledPlugin(pluginDir, '0.1.0');

    const missingAssetFetch = async (url, init = {}) => {
      if (url.startsWith('https://api.github.com/')) {
        return {
          ok: false,
          status: 403,
          headers: new Headers({ 'x-ratelimit-remaining': '0' }),
          text: async () => '{"message":"API rate limit exceeded"}'
        };
      }
      if (url === 'https://github.com/example/agy-commit-pilot/releases/latest') {
        return {
          ok: false,
          status: 302,
          headers: new Headers({
            location: 'https://github.com/example/agy-commit-pilot/releases/tag/v0.2.6'
          })
        };
      }
      if (init.method === 'HEAD') {
        return { ok: false, status: 404 };
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const missingInfo = await checkGithubReleaseUpdate(pluginDir, {
      fetchImpl: missingAssetFetch,
      useCache: false
    });
    assert.equal(missingInfo.hasUpdate, true);
    assert.equal(missingInfo.canAutoApply, false);
    assert.match(missingInfo.reason, /缺少预构建 \.tar\.gz/);

    clearGithubReleaseCache();
    const bothFailFetch = async (url) => {
      if (url.startsWith('https://api.github.com/')) {
        return {
          ok: false,
          status: 403,
          headers: new Headers({ 'x-ratelimit-remaining': '0' }),
          text: async () => '{"message":"API rate limit exceeded for 31.58.133.188"}'
        };
      }
      return { ok: false, status: 503 };
    };

    const failInfo = await checkGithubReleaseUpdate(pluginDir, {
      fetchImpl: bothFailFetch,
      useCache: false
    });
    assert.equal(failInfo.hasUpdate, false);
    assert.match(failInfo.error, /HTTP 403/);
    assert.match(failInfo.error, /请求频率受限/);
    assert.doesNotMatch(failInfo.error, /\{"message":/);
  } finally {
    clearGithubReleaseCache();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('checkGithubReleaseUpdate caches ETag and reuses cached release on 304 Not Modified', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-upd-etag-'));
  clearGithubReleaseCache();
  try {
    const pluginDir = join(dir, 'plugin');
    makeInstalledPlugin(pluginDir, '0.1.0');

    let step = 0;
    const seenIfNoneMatch = [];
    const fakeFetch = async (_url, init = {}) => {
      step += 1;
      seenIfNoneMatch.push(init.headers?.['If-None-Match'] || '');
      if (step === 1) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ etag: '"etag-v020"' }),
          json: async () => ({
            tag_name: 'v0.2.0',
            name: 'v0.2.0',
            html_url: 'https://github.com/example/agy-commit-pilot/releases/tag/v0.2.0',
            assets: [
              {
                name: 'agy-commit-pilot-v0.2.0.tar.gz',
                browser_download_url: 'https://downloads.example/agy-commit-pilot-v0.2.0.tar.gz',
                size: 12345
              }
            ]
          })
        };
      }
      return { ok: false, status: 304 };
    };

    const first = await checkGithubReleaseUpdate(pluginDir, { fetchImpl: fakeFetch });
    const second = await checkGithubReleaseUpdate(pluginDir, { fetchImpl: fakeFetch });

    assert.deepEqual(seenIfNoneMatch, ['', '"etag-v020"']);
    assert.equal(first.hasUpdate, true);
    assert.equal(first.latestVersion, '0.2.0');
    assert.equal(second.hasUpdate, true);
    assert.equal(second.latestVersion, '0.2.0');
    assert.equal(second.assetName, 'agy-commit-pilot-v0.2.0.tar.gz');
  } finally {
    clearGithubReleaseCache();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('checkGithubReleaseUpdate sends Bearer token and bypasses unauthenticated cooldown', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-upd-token-'));
  clearGithubReleaseCache();
  try {
    const pluginDir = join(dir, 'plugin');
    makeInstalledPlugin(pluginDir, '0.1.0');

    const authHeaders = [];
    const fakeFetch = async (url, init = {}) => {
      if (url.startsWith('https://api.github.com/')) {
        authHeaders.push(init.headers?.Authorization || '');
        if (!init.headers?.Authorization) {
          return {
            ok: false,
            status: 403,
            headers: new Headers({ 'x-ratelimit-remaining': '0' }),
            text: async () => '{"message":"API rate limit exceeded"}'
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: 'v0.2.1',
            name: 'v0.2.1',
            assets: [
              {
                name: 'agy-commit-pilot-v0.2.1.tar.gz',
                browser_download_url: 'https://downloads.example/agy-commit-pilot-v0.2.1.tar.gz'
              }
            ]
          })
        };
      }
      if (url === 'https://github.com/example/agy-commit-pilot/releases/latest') {
        return {
          ok: false,
          status: 302,
          headers: new Headers({
            location: 'https://github.com/example/agy-commit-pilot/releases/tag/v0.2.1'
          })
        };
      }
      if (init.method === 'HEAD') {
        return { ok: false, status: 302 };
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    // Trigger unauthenticated cooldown first.
    await checkGithubReleaseUpdate(pluginDir, { fetchImpl: fakeFetch });
    // Token call should still hit api.github.com with Bearer token.
    const authed = await checkGithubReleaseUpdate(pluginDir, {
      fetchImpl: fakeFetch,
      token: 'ghp_test123'
    });
    assert.deepEqual(authHeaders, ['', 'Bearer ghp_test123']);
    assert.equal(authed.hasUpdate, true);
    assert.equal(authed.latestVersion, '0.2.1');
  } finally {
    clearGithubReleaseCache();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('applyGithubReleaseUpdate completes update end-to-end when API returns 403 rate limit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-upd-apply-403-'));
  clearGithubReleaseCache();
  try {
    const pluginDir = join(dir, 'plugin');
    const dataDir = join(dir, 'data');
    makeInstalledPlugin(pluginDir, '0.1.0');
    const { buf, sha } = makeReleaseArchive(dir, '0.2.4');

    const fakeFetch = async (url, init = {}) => {
      if (url.startsWith('https://api.github.com/')) {
        return {
          ok: false,
          status: 403,
          headers: new Headers({ 'x-ratelimit-remaining': '0' }),
          text: async () => '{"message":"API rate limit exceeded for 31.58.133.188"}'
        };
      }
      if (url === 'https://github.com/example/agy-commit-pilot/releases/latest') {
        return {
          ok: false,
          status: 302,
          headers: new Headers({
            location: 'https://github.com/example/agy-commit-pilot/releases/tag/v0.2.4'
          })
        };
      }
      if (init.method === 'HEAD') {
        return { ok: false, status: 302 };
      }
      if (url.endsWith('.sha256')) {
        return { ok: true, status: 200, text: async () => `${sha}  agy-commit-pilot-v0.2.4.tar.gz\n` };
      }
      if (url.endsWith('.tar.gz')) {
        return { ok: true, status: 200, arrayBuffer: async () => buf };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await applyGithubReleaseUpdate(pluginDir, { fetchImpl: fakeFetch, dataDir });
    assert.equal(res.applied, true);
    assert.equal(res.version, '0.2.4');
    assert.match(readFileSync(join(pluginDir, 'dist', 'app.html'), 'utf8'), /v2/);
  } finally {
    clearGithubReleaseCache();
    rmSync(dir, { recursive: true, force: true });
  }
});
