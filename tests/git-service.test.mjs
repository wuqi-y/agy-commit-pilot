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
