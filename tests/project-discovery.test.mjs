import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { pickDirectory } from '../server/dir-picker.mjs';
import { discoverProjectsAndRepos, readAntigravityProjects } from '../server/project-discovery.mjs';
import { PromptStore } from '../server/prompt-store.mjs';

function makeGitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), '# test\n');
  execFileSync('git', ['add', 'README.md'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: dir });
}

test('readAntigravityProjects parses folderUri and gitFolder.folderUri while skipping sidecars', () => {
  const root = mkdtempSync(join(tmpdir(), 'cp-proj-'));
  try {
    const configDir = join(root, 'config');
    const projectsDir = join(configDir, 'projects');
    const repoA = join(root, 'demo-repo-a');
    const folderB = join(root, 'plain-folder');
    mkdirSync(projectsDir, { recursive: true });
    mkdirSync(repoA, { recursive: true });
    mkdirSync(folderB, { recursive: true });

    writeFileSync(
      join(projectsDir, 'p1.json'),
      JSON.stringify({
        id: 'proj-1',
        name: 'demo-repo-a',
        projectResources: {
          resources: [{ gitFolder: { folderUri: pathToFileURL(repoA).href, defaultBranch: 'main' } }]
        }
      })
    );
    writeFileSync(
      join(projectsDir, 'p2.json'),
      JSON.stringify({
        id: 'proj-2',
        name: 'plain-folder',
        projectResources: {
          resources: [{ folderUri: pathToFileURL(folderB).href }]
        }
      })
    );
    writeFileSync(
      join(projectsDir, 'sidecar.json'),
      JSON.stringify({
        id: 'sidecar-1',
        name: 'agy-commit-pilot/bridge',
        projectResources: {},
        sidecar: { sidecarId: 'agy-commit-pilot/bridge' }
      })
    );

    const parsed = readAntigravityProjects({ configDir });
    assert.equal(parsed.length, 2);
    const names = parsed.map((p) => p.name).sort();
    assert.deepEqual(names, ['demo-repo-a', 'plain-folder']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('discoverProjectsAndRepos ranks active Antigravity projects and marks non-git workspaces', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cp-disc-')));
  try {
    const configDir = join(root, 'config');
    const projectsDir = join(configDir, 'projects');
    const repoA = join(root, 'repo-alpha');
    const repoB = join(root, 'repo-beta');
    const nonGitWs = join(root, 'non-git-ws');
    mkdirSync(projectsDir, { recursive: true });
    makeGitRepo(repoA);
    makeGitRepo(repoB);
    mkdirSync(nonGitWs, { recursive: true });

    writeFileSync(
      join(projectsDir, 'a.json'),
      JSON.stringify({
        id: 'id-alpha',
        name: 'Alpha Project',
        projectResources: { resources: [{ gitFolder: { folderUri: pathToFileURL(repoA).href } }] }
      })
    );
    writeFileSync(
      join(projectsDir, 'b.json'),
      JSON.stringify({
        id: 'id-beta',
        name: 'Beta Project',
        projectResources: { resources: [{ folderUri: pathToFileURL(repoB).href }] }
      })
    );
    writeFileSync(
      join(projectsDir, 'c.json'),
      JSON.stringify({
        id: 'id-nongit',
        name: 'NonGit Workspace',
        projectResources: { resources: [{ folderUri: pathToFileURL(nonGitWs).href }] }
      })
    );

    const fakeFetch = async () => ({
      ok: true,
      json: async () => ({
        conversations: [
          { metadata: { projectId: 'id-beta' }, state: { updateTime: '2026-11-27T10:00:00Z' } },
          { metadata: { projectId: 'id-alpha' }, state: { updateTime: '2026-11-27T09:00:00Z' } }
        ]
      })
    });

    const result = await discoverProjectsAndRepos({
      rootPaths: [nonGitWs],
      configDir,
      lsRuntime: { lsAddress: 'localhost:1234', csrfToken: 'tok' },
      fetchImpl: fakeFetch
    });

    assert.equal(result.repos.length, 2);
    assert.equal(result.activeRepo, repoB);
    const nonGitItem = result.projects.find((p) => p.name === 'NonGit Workspace');
    assert.ok(nonGitItem);
    assert.equal(nonGitItem.isCurrent, true);
    assert.equal(nonGitItem.isGitRepo, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pickDirectory normalizes selected path and handles user cancellation', async () => {
  const picked = await pickDirectory({
    platform: 'darwin',
    execFileImpl: async () => ({ stdout: '/Users/demo/my-repo/\n', stderr: '' })
  });
  assert.deepEqual(picked, { cancelled: false, path: '/Users/demo/my-repo' });

  const cancelled = await pickDirectory({
    platform: 'darwin',
    execFileImpl: async () => {
      const err = new Error('execution error: User canceled. (-128)');
      err.code = 1;
      throw err;
    }
  });
  assert.deepEqual(cancelled, { cancelled: true, path: null });

  let capturedWinArgs = null;
  let capturedWinOpts = null;
  const winPicked = await pickDirectory({
    platform: 'win32',
    execFileImpl: async (_cmd, args, opts) => {
      capturedWinArgs = args;
      capturedWinOpts = opts;
      return { stdout: 'C:\\Users\\张三\\LinkDeck\\\r\n', stderr: '' };
    }
  });
  assert.deepEqual(winPicked, { cancelled: false, path: 'C:\\Users\\张三\\LinkDeck' });
  assert.ok(capturedWinArgs.some((a) => String(a).includes('UTF8Encoding')));
  assert.equal(capturedWinOpts.windowsHide, true);
});

test('PromptStore retains up to 20 history records per repository without evicting other projects', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-hist-'));
  try {
    const store = new PromptStore(dir);
    store.appendHistory({
      repoPath: '/repos/project-a',
      branch: 'main',
      engine: 'app-ls',
      engineLabel: 'App LS',
      model: 'flash',
      message: 'feat(a): keep project a history'
    });
    for (let i = 0; i < 22; i++) {
      store.appendHistory({
        repoPath: '/repos/project-b',
        branch: 'main',
        engine: 'app-ls',
        engineLabel: 'App LS',
        model: 'flash',
        message: `feat(b): entry ${i}`
      });
    }
    const history = store.getConfig().history;
    const repoA = history.filter((h) => h.repoPath === '/repos/project-a');
    const repoB = history.filter((h) => h.repoPath === '/repos/project-b');
    assert.equal(repoA.length, 1);
    assert.equal(repoA[0].message, 'feat(a): keep project a history');
    assert.equal(repoB.length, 20);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
