import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  cleanModelOutput,
  extractTextFromTranscript,
  generateCommitMessage,
  generateWithAgyAcp,
  resolveAgyBinary
} from '../server/ai-engine.mjs';

test('cleanModelOutput strips surrounding markdown fences', () => {
  const raw = '```text\nfeat(ui): add diff viewer\n\n- render unified diff\n```';
  assert.equal(cleanModelOutput(raw), 'feat(ui): add diff viewer\n\n- render unified diff');
});

test('extractTextFromTranscript returns latest MODEL response', () => {
  const jsonl = [
    JSON.stringify({ source: 'USER', content: 'prompt' }),
    JSON.stringify({ source: 'MODEL', content: 'draft 1' }),
    JSON.stringify({ source: 'MODEL', content: 'feat(core): final commit' })
  ].join('\n');
  assert.equal(extractTextFromTranscript(jsonl), 'feat(core): final commit');
});

test('generateCommitMessage prefers app-ls and falls back to cli-acp with metadata', async () => {
  const res = await generateCommitMessage({
    prompt: 'diff here',
    cwd: process.cwd(),
    engineMode: 'auto',
    model: 'flash',
    appRunner: async () => {
      throw new Error('LS unreachable');
    },
    acpRunner: async ({ model }) => ({
      message: 'fix(engine): handle fallback',
      engineInfo: {
        engine: 'cli-acp',
        engineLabel: 'agy CLI (ACP stdio v1)',
        protocol: 'Agent Client Protocol',
        model,
        durationMs: 120
      }
    })
  });

  assert.equal(res.message, 'fix(engine): handle fallback');
  assert.equal(res.engineInfo.engine, 'cli-acp');
  assert.equal(res.engineInfo.fallbackFrom, 'app-ls');
  assert.match(res.engineInfo.fallbackReason, /LS unreachable|未检测到/);
});

test('generateWithAgyAcp exchanges ACP initialize, session/new, and session/prompt', async () => {
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};

    let buf = '';
    child.stdin.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          child.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.18' } }
            }) + '\n'
          );
        } else if (msg.method === 'session/new') {
          child.stdout.write(
            JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-1' } }) + '\n'
          );
        } else if (msg.method === 'session/prompt') {
          child.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: 'sess-1',
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'feat(acp): stream ok' } }
              }
            }) + '\n'
          );
          child.stdout.write(
            JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n'
          );
        }
      }
    });

    return child;
  };

  const out = await generateWithAgyAcp({
    prompt: 'generate commit',
    cwd: process.cwd(),
    agyBin: '/fake/agy',
    spawnImpl: fakeSpawn
  });

  assert.equal(out.message, 'feat(acp): stream ok');
  assert.equal(out.engineInfo.engine, 'cli-acp');
});

test('resolveAgyBinary finds Windows LOCALAPPDATA agy.exe under non-ASCII username without calling where', () => {
  const expected = 'C:\\Users\\张三\\AppData\\Local\\agy\\bin\\agy.exe';
  let whereCalled = false;
  const found = resolveAgyBinary({
    platform: 'win32',
    homeDir: 'C:\\Users\\张三',
    env: {
      LocalAppData: 'C:\\Users\\张三\\AppData\\Local',
      Path: 'C:\\Windows\\System32'
    },
    existsSyncImpl: (p) => p === expected,
    spawnSyncImpl: () => {
      whereCalled = true;
      return { status: 0, stdout: 'C:\\Users\\\uFFFD\uFFFD\\AppData\\Local\\agy\\bin\\agy.exe\r\n' };
    }
  });

  assert.equal(found, expected);
  assert.equal(whereCalled, false);
});

test('resolveAgyBinary scans Unicode PATH on Windows and prefers .exe over .cmd', () => {
  const exePath = 'D:\\工具\\agy bin\\agy.exe';
  const cmdPath = 'D:\\工具\\agy bin\\agy.cmd';
  let whereCalled = false;
  const found = resolveAgyBinary({
    platform: 'win32',
    homeDir: 'C:\\Users\\张三',
    env: {
      LocalAppData: 'C:\\Users\\张三\\AppData\\Local',
      Path: 'C:\\Windows\\System32;"D:\\工具\\agy bin"'
    },
    existsSyncImpl: (p) => p === exePath || p === cmdPath,
    spawnSyncImpl: () => {
      whereCalled = true;
      return { status: 1, stdout: '' };
    }
  });

  assert.equal(found, exePath);
  assert.equal(whereCalled, false);
});

test('resolveAgyBinary ignores garbled non-existent paths returned by Windows where fallback', () => {
  const found = resolveAgyBinary({
    platform: 'win32',
    homeDir: 'C:\\Users\\张三',
    env: {
      LOCALAPPDATA: 'C:\\Users\\张三\\AppData\\Local',
      PATH: 'C:\\Windows\\System32'
    },
    existsSyncImpl: () => false,
    spawnSyncImpl: () => ({
      status: 0,
      stdout: 'C:\\Users\\\uFFFD\uFFFD\\AppData\\Local\\agy\\bin\\agy.exe\r\n'
    })
  });

  assert.equal(found, null);
});

test('generateWithAgyAcp wraps Windows .cmd binaries via cmd.exe and hides console window', async () => {
  const calls = [];
  const fakeSpawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};

    let buf = '';
    child.stdin.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
        } else if (msg.method === 'session/new') {
          child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1' } }) + '\n');
        } else if (msg.method === 'session/prompt') {
          child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { text: 'fix(win): cmd ok' } }) + '\n');
        }
      }
    });
    return child;
  };

  const out = await generateWithAgyAcp({
    prompt: 'diff',
    cwd: 'C:\\Users\\张三\\repo',
    platform: 'win32',
    agyBin: 'C:\\Users\\张三\\AppData\\Local\\agy\\bin\\agy.cmd',
    spawnImpl: fakeSpawn
  });

  assert.equal(out.message, 'fix(win): cmd ok');
  assert.equal(calls.length, 1);
  assert.match(calls[0].cmd, /cmd\.exe$/i);
  assert.deepEqual(calls[0].args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(calls[0].args[3], '""C:\\Users\\张三\\AppData\\Local\\agy\\bin\\agy.cmd" acp --disable-telemetry"');
  assert.equal(calls[0].opts.windowsHide, true);
  assert.equal(calls[0].opts.windowsVerbatimArguments, true);
});
