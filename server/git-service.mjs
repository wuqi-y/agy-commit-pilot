import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const LOCKFILE_NAMES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'bun.lock',
  'Cargo.lock',
  'poetry.lock',
  'composer.lock',
  'Gemfile.lock',
  'go.sum'
]);

const MAX_BUFFER = 16 * 1024 * 1024;
const MAX_UNTRACKED_PREVIEW_BYTES = 64 * 1024;

export function isLockfile(filePath) {
  const base = filePath.split(/[\\/]/).pop() || '';
  return LOCKFILE_NAMES.has(base);
}

export async function execGit(repoPath, args, { allowFailure = false } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd: repoPath,
      maxBuffer: MAX_BUFFER,
      encoding: 'utf8'
    });
    return { ok: true, stdout, stderr };
  } catch (err) {
    if (allowFailure) {
      return { ok: false, stdout: err.stdout || '', stderr: err.stderr || err.message, code: err.code };
    }
    const detail = (err.stderr || err.stdout || err.message || '').trim();
    throw new Error(`git ${args[0]} failed: ${detail}`);
  }
}

export async function resolveRepoRoot(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return null;
  const resolved = resolve(targetPath);
  if (!existsSync(resolved)) return null;
  const stat = statSync(resolved);
  const cwd = stat.isDirectory() ? resolved : resolve(resolved, '..');
  const res = await execGit(cwd, ['rev-parse', '--show-toplevel'], { allowFailure: true });
  if (!res.ok) return null;
  return res.stdout.trim() || null;
}

export async function discoverRepos(candidates = []) {
  const roots = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const root = await resolveRepoRoot(candidate);
    if (root && !seen.has(root)) {
      seen.add(root);
      roots.push(root);
    }
  }
  return roots;
}

export function assertRepoRelativePath(repoRoot, filePath) {
  if (!filePath || typeof filePath !== 'string') {
    throw new Error('Invalid file path');
  }
  const abs = resolve(repoRoot, filePath);
  const rel = relative(resolve(repoRoot), abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Path escapes repository root: ${filePath}`);
  }
  return filePath;
}

export function parsePorcelainZ(raw) {
  const tokens = raw.split('\0').filter((t) => t.length > 0);
  let branch = 'HEAD';
  let ahead = 0;
  let behind = 0;
  const staged = [];
  const unstaged = [];
  const untracked = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.startsWith('## ')) {
      const header = token.slice(3);
      if (header.startsWith('No commits yet on ')) {
        branch = header.slice('No commits yet on '.length).trim();
      } else {
        const dotIdx = header.indexOf('...');
        branch = (dotIdx >= 0 ? header.slice(0, dotIdx) : header.split(' ')[0]).trim();
        const aheadMatch = header.match(/ahead (\d+)/);
        const behindMatch = header.match(/behind (\d+)/);
        if (aheadMatch) ahead = Number(aheadMatch[1]);
        if (behindMatch) behind = Number(behindMatch[1]);
      }
      continue;
    }

    if (token.length < 4) continue;
    const x = token[0];
    const y = token[1];
    const path = token.slice(3);
    let origPath = null;
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      origPath = tokens[i + 1] || null;
      i++;
    }

    if (x === '?' && y === '?') {
      untracked.push({ path, status: '?', scope: 'untracked' });
      continue;
    }
    if (x !== ' ' && x !== '?') {
      staged.push({ path, origPath, status: x, scope: 'staged' });
    }
    if (y !== ' ' && y !== '?') {
      unstaged.push({ path, origPath, status: y, scope: 'unstaged' });
    }
  }

  return { branch, ahead, behind, staged, unstaged, untracked };
}

function parseNumstat(raw) {
  const map = new Map();
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const additions = parts[0] === '-' ? null : Number(parts[0]);
    const deletions = parts[1] === '-' ? null : Number(parts[1]);
    const filePath = parts.slice(2).join('\t');
    map.set(filePath, {
      insertions: Number.isFinite(additions) ? additions : 0,
      deletions: Number.isFinite(deletions) ? deletions : 0,
      binary: parts[0] === '-' || parts[1] === '-'
    });
  }
  return map;
}

export async function getRepoState(repoPath) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) {
    throw new Error(`Not a Git repository: ${repoPath}`);
  }

  const [statusRes, stagedNumRes, unstagedNumRes, headRes, logRes, remoteRes, upstreamRes] =
    await Promise.all([
      execGit(root, ['status', '--porcelain=v1', '-z', '-b', '-uall']),
      execGit(root, ['diff', '--cached', '--numstat'], { allowFailure: true }),
      execGit(root, ['diff', '--numstat'], { allowFailure: true }),
      execGit(root, ['log', '-1', '--pretty=format:%h%x09%s'], { allowFailure: true }),
      execGit(root, ['log', '-n', '5', '--pretty=format:%h %s'], { allowFailure: true }),
      execGit(root, ['remote'], { allowFailure: true }),
      execGit(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], {
        allowFailure: true
      })
    ]);

  const parsed = parsePorcelainZ(statusRes.stdout);
  const stagedStats = parseNumstat(stagedNumRes.stdout || '');
  const unstagedStats = parseNumstat(unstagedNumRes.stdout || '');
  const remotes = (remoteRes.ok ? remoteRes.stdout.trim() : '')
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter(Boolean);
  const upstream = upstreamRes.ok ? upstreamRes.stdout.trim() : '';

  const attachStats = (items, statsMap) =>
    items.map((item) => ({
      ...item,
      ...(statsMap.get(item.path) || { insertions: 0, deletions: 0, binary: false })
    }));

  const headParts = (headRes.ok ? headRes.stdout.trim() : '').split('\t');
  const recentCommits = (logRes.ok ? logRes.stdout.trim() : '')
    .split(/\r?\n/)
    .filter(Boolean);

  return {
    repoRoot: root,
    branch: parsed.branch,
    ahead: parsed.ahead,
    behind: parsed.behind,
    remotes,
    hasRemote: remotes.length > 0,
    upstream,
    hasUpstream: Boolean(upstream),
    hasHead: Boolean(headRes.ok && headParts[0]),
    headSha: headParts[0] || '',
    headSubject: headParts[1] || '',
    recentCommits,
    staged: attachStats(parsed.staged, stagedStats),
    unstaged: attachStats(parsed.unstaged, unstagedStats),
    untracked: parsed.untracked.map((u) => ({ ...u, insertions: 0, deletions: 0, binary: false }))
  };
}

export async function getFileDiff(repoPath, { filePath, scope = 'unstaged' }) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);
  assertRepoRelativePath(root, filePath);

  if (scope === 'untracked') {
    const abs = resolve(root, filePath);
    if (!existsSync(abs)) return { filePath, scope, diff: '', binary: false, empty: true };
    const st = statSync(abs);
    if (st.size > MAX_UNTRACKED_PREVIEW_BYTES) {
      return {
        filePath,
        scope,
        binary: false,
        truncated: true,
        diff: `--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1 @@\n+[File too large to preview: ${st.size} bytes]`
      };
    }
    const buf = readFileSync(abs);
    if (buf.includes(0)) {
      return { filePath, scope, binary: true, diff: `Binary file ${filePath} (${st.size} bytes)` };
    }
    const lines = buf.toString('utf8').split(/\r?\n/);
    const body = lines.map((l) => `+${l}`).join('\n');
    return {
      filePath,
      scope,
      binary: false,
      diff: `--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${lines.length} @@\n${body}`
    };
  }

  const args = scope === 'staged'
    ? ['diff', '--cached', '--no-color', '--', filePath]
    : ['diff', '--no-color', '--', filePath];
  const res = await execGit(root, args, { allowFailure: true });
  return {
    filePath,
    scope,
    binary: /Binary files .* differ/.test(res.stdout),
    diff: res.stdout || ''
  };
}

export async function stageFiles(repoPath, paths = []) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);
  if (!paths.length) return getRepoState(root);
  const safePaths = paths.map((p) => assertRepoRelativePath(root, p));
  await execGit(root, ['add', '--', ...safePaths]);
  return getRepoState(root);
}

export async function stageAll(repoPath) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);
  await execGit(root, ['add', '-A']);
  return getRepoState(root);
}

export async function unstageFiles(repoPath, paths = []) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);
  if (!paths.length) return getRepoState(root);
  const safePaths = paths.map((p) => assertRepoRelativePath(root, p));
  const restoreRes = await execGit(root, ['restore', '--staged', '--', ...safePaths], { allowFailure: true });
  if (!restoreRes.ok) {
    // Fallback for repos without an initial commit (no HEAD) or older git versions.
    const resetRes = await execGit(root, ['reset', 'HEAD', '--', ...safePaths], { allowFailure: true });
    if (!resetRes.ok) {
      await execGit(root, ['rm', '--cached', '--', ...safePaths]);
    }
  }
  return getRepoState(root);
}

export async function unstageAll(repoPath) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);
  const resetRes = await execGit(root, ['reset', 'HEAD'], { allowFailure: true });
  if (!resetRes.ok) {
    await execGit(root, ['rm', '-r', '--cached', '--ignore-unmatch', '.']);
  }
  return getRepoState(root);
}

export async function discardFiles(repoPath, paths = [], { untracked = false } = {}) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);
  if (!paths.length) return getRepoState(root);
  const safePaths = paths.map((p) => assertRepoRelativePath(root, p));
  if (untracked) {
    await execGit(root, ['clean', '-fd', '--', ...safePaths]);
  } else {
    const res = await execGit(root, ['restore', '--worktree', '--', ...safePaths], { allowFailure: true });
    if (!res.ok) {
      await execGit(root, ['checkout', '--', ...safePaths]);
    }
  }
  return getRepoState(root);
}

export async function collectGenerationDiff(repoPath, { scope = 'auto', excludeLockfiles = true, maxDiffChars = 24000 } = {}) {
  const state = await getRepoState(repoPath);
  const root = state.repoRoot;
  const hasStaged = state.staged.length > 0;
  const hasUnstaged = state.unstaged.length > 0 || state.untracked.length > 0;

  let effectiveScope = scope;
  if (scope === 'auto') {
    effectiveScope = hasStaged ? 'staged' : 'all';
  }

  if (effectiveScope === 'staged' && !hasStaged) {
    throw new Error('暂存区为空，请先勾选文件执行 git add，或切换为分析全部工作区改动。');
  }
  if (effectiveScope === 'all' && !hasStaged && !hasUnstaged) {
    throw new Error('当前工作区没有任何变更。');
  }

  const targetFiles = effectiveScope === 'staged'
    ? state.staged.map((f) => f.path)
    : [...new Set([
        ...state.staged.map((f) => f.path),
        ...state.unstaged.map((f) => f.path),
        ...state.untracked.map((f) => f.path)
      ])];

  const diffFiles = excludeLockfiles ? targetFiles.filter((f) => !isLockfile(f)) : targetFiles;
  const omittedLockfiles = excludeLockfiles ? targetFiles.filter((f) => isLockfile(f)) : [];

  let statText = '';
  let diffText = '';

  if (effectiveScope === 'staged') {
    const statRes = await execGit(root, ['diff', '--cached', '--stat', '--no-color']);
    statText = statRes.stdout.trim();
    if (diffFiles.length > 0) {
      const diffRes = await execGit(root, ['diff', '--cached', '--no-color', '--', ...diffFiles]);
      diffText = diffRes.stdout;
    }
  } else {
    const parts = [];
    const tracked = diffFiles.filter((f) => !state.untracked.some((u) => u.path === f));
    if (state.hasHead) {
      const statRes = await execGit(root, ['diff', 'HEAD', '--stat', '--no-color'], { allowFailure: true });
      statText = statRes.stdout.trim();
      if (tracked.length > 0) {
        const diffRes = await execGit(root, ['diff', 'HEAD', '--no-color', '--', ...tracked], { allowFailure: true });
        if (diffRes.stdout) parts.push(diffRes.stdout);
      }
    } else {
      const statRes = await execGit(root, ['diff', '--cached', '--stat', '--no-color'], { allowFailure: true });
      statText = statRes.stdout.trim();
      if (tracked.length > 0) {
        const diffRes = await execGit(root, ['diff', '--cached', '--no-color', '--', ...tracked], { allowFailure: true });
        if (diffRes.stdout) parts.push(diffRes.stdout);
      }
    }
    for (const u of state.untracked) {
      if (excludeLockfiles && isLockfile(u.path)) continue;
      const uDiff = await getFileDiff(root, { filePath: u.path, scope: 'untracked' });
      if (uDiff.diff) parts.push(uDiff.diff);
    }
    diffText = parts.join('\n');
  }

  if (omittedLockfiles.length > 0) {
    statText += `\n(已省略锁文件详尽 Diff: ${omittedLockfiles.join(', ')})`;
  }

  let truncated = false;
  if (diffText.length > maxDiffChars) {
    truncated = true;
    diffText = `${diffText.slice(0, maxDiffChars)}\n\n... [Diff 已截断，仅保留前 ${maxDiffChars} 字符，完整变更文件列表见统计信息]`;
  }

  return {
    repoRoot: root,
    branch: state.branch,
    effectiveScope,
    hasStaged,
    files: targetFiles,
    stat: statText || targetFiles.join('\n'),
    recentCommits: state.recentCommits,
    diff: diffText,
    truncated
  };
}

export async function commitChanges(repoPath, { message, amend = false } = {}) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);
  const cleanMsg = String(message || '').trim();
  if (!cleanMsg) throw new Error('Commit Message 不能为空');

  if (!amend) {
    const state = await getRepoState(root);
    if (state.staged.length === 0) {
      throw new Error('暂存区为空，请先手动勾选文件执行 git add 后再提交');
    }
  }

  const args = ['commit', '-F', '-'];
  if (amend) args.push('--amend');

  await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('git', args, { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    let stdout = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', rejectPromise);
    child.on('close', (code) => {
      if (code === 0) resolvePromise(stdout);
      else rejectPromise(new Error((stderr || stdout || `git commit exited ${code}`).trim()));
    });
    child.stdin.end(cleanMsg + '\n');
  });

  const headRes = await execGit(root, ['log', '-1', '--pretty=format:%h%x09%s']);
  const [sha = '', subject = ''] = headRes.stdout.trim().split('\t');
  return { sha, subject, state: await getRepoState(root) };
}

export async function pushChanges(repoPath, { setUpstream = true, remote } = {}) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);

  const state = await getRepoState(root);
  if (!state.hasRemote) {
    throw new Error('当前仓库尚未配置远程仓库（remote），请先添加 origin 后再推送');
  }

  const branchRes = await execGit(root, ['symbolic-ref', '--short', 'HEAD'], { allowFailure: true });
  const branch = branchRes.ok ? branchRes.stdout.trim() : '';
  if (!branch) {
    throw new Error('当前处于游离 HEAD 状态，请先切换到具体分支后再推送');
  }

  let targetRemote = remote || (state.remotes.includes('origin') ? 'origin' : state.remotes[0]);
  let args = ['push'];
  let upstreamSet = false;

  if (state.hasUpstream && state.upstream.includes('/')) {
    targetRemote = state.upstream.split('/')[0];
  } else {
    args = setUpstream ? ['push', '-u', targetRemote, branch] : ['push', targetRemote, branch];
    upstreamSet = Boolean(setUpstream);
  }

  const { stdout, stderr } = await new Promise((resolvePromise, rejectPromise) => {
    execFile(
      'git',
      args,
      {
        cwd: root,
        maxBuffer: MAX_BUFFER,
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
      },
      (err, out, errOut) => {
        if (err) {
          const detail = (errOut || out || err.message || '').trim();
          rejectPromise(new Error(`git push 失败：${detail}`));
          return;
        }
        resolvePromise({ stdout: out || '', stderr: errOut || '' });
      }
    );
  });

  const nextState = await getRepoState(root);
  return {
    remote: targetRemote,
    branch,
    upstream: nextState.upstream || `${targetRemote}/${branch}`,
    upstreamSet,
    output: [stdout, stderr].filter(Boolean).join('\n').trim(),
    state: nextState
  };
}
