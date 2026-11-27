import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  collectGenerationDiff,
  commitChanges,
  getFileDiff,
  getRepoState,
  parsePorcelainZ,
  pushChanges,
  stageFiles,
  unstageFiles
} from '../server/git-service.mjs';

function makeTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'cp-git-'));
  execFileSync('git', ['init'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), '# demo\n');
  execFileSync('git', ['add', 'README.md'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: dir });
  return dir;
}

test('parsePorcelainZ parses branch, staged, unstaged, and untracked entries', () => {
  const raw = [
    '## main...origin/main [ahead 1]',
    'M  src/a.ts',
    ' M src/b.ts',
    '?? new file.ts',
    ''
  ].join('\0');
  const parsed = parsePorcelainZ(raw);
  assert.equal(parsed.branch, 'main');
  assert.equal(parsed.ahead, 1);
  assert.equal(parsed.staged.length, 1);
  assert.equal(parsed.staged[0].path, 'src/a.ts');
  assert.equal(parsed.unstaged.length, 1);
  assert.equal(parsed.unstaged[0].path, 'src/b.ts');
  assert.equal(parsed.untracked.length, 1);
  assert.equal(parsed.untracked[0].path, 'new file.ts');
});

test('git-service supports visual stage, diff preview, unstage, and commit', async () => {
  const repo = makeTempRepo();
  try {
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src', 'auth.ts'), 'export const token = 1;\n');
    writeFileSync(join(repo, 'README.md'), '# demo\nupdated\n');
    writeFileSync(join(repo, 'package-lock.json'), '{"lockfileVersion":3}\n');

    let state = await getRepoState(repo);
    assert.equal(state.staged.length, 0);
    assert.equal(state.unstaged.length, 1);
    assert.equal(state.untracked.length, 2);

    const untrackedDiff = await getFileDiff(repo, { filePath: 'src/auth.ts', scope: 'untracked' });
    assert.match(untrackedDiff.diff, /\+export const token = 1;/);

    state = await stageFiles(repo, ['src/auth.ts', 'package-lock.json']);
    assert.equal(state.staged.length, 2);

    const genCtx = await collectGenerationDiff(repo, { scope: 'auto', excludeLockfiles: true });
    assert.equal(genCtx.effectiveScope, 'staged');
    assert.match(genCtx.diff, /export const token = 1/);
    assert.doesNotMatch(genCtx.diff, /lockfileVersion/);
    assert.match(genCtx.stat, /已省略锁文件详尽 Diff: package-lock\.json/);

    state = await unstageFiles(repo, ['package-lock.json']);
    assert.equal(state.staged.length, 1);

    const committed = await commitChanges(repo, { message: 'feat(auth): add token module' });
    assert.ok(committed.sha);
    assert.equal(committed.subject, 'feat(auth): add token module');
    assert.equal(committed.state.staged.length, 0);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('pushChanges pushes branch to bare remote and updates upstream/ahead counts', async () => {
  const base = mkdtempSync(join(tmpdir(), 'cp-push-'));
  const bare = join(base, 'remote.git');
  const repo = join(base, 'local');
  try {
    mkdirSync(bare, { recursive: true });
    execFileSync('git', ['init', '--bare'], { cwd: bare });
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo });
    writeFileSync(join(repo, 'README.md'), '# push demo\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: repo });

    let state = await getRepoState(repo);
    assert.equal(state.hasRemote, false);
    await assert.rejects(() => pushChanges(repo), /尚未配置远程仓库/);

    execFileSync('git', ['remote', 'add', 'origin', bare], { cwd: repo });
    state = await getRepoState(repo);
    assert.equal(state.hasRemote, true);
    assert.equal(state.hasUpstream, false);

    const firstPush = await pushChanges(repo);
    assert.equal(firstPush.remote, 'origin');
    assert.equal(firstPush.branch, 'main');
    assert.equal(firstPush.upstreamSet, true);
    assert.equal(firstPush.state.hasUpstream, true);
    assert.equal(firstPush.state.ahead, 0);

    writeFileSync(join(repo, 'README.md'), '# push demo v2\n');
    await stageFiles(repo, ['README.md']);
    const committed = await commitChanges(repo, { message: 'docs: update readme' });
    assert.equal(committed.state.ahead, 1);

    const secondPush = await pushChanges(repo);
    assert.equal(secondPush.upstreamSet, false);
    assert.equal(secondPush.state.ahead, 0);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
