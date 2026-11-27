import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  cleanModelOutput,
  extractTextFromTranscript,
  generateCommitMessage,
  generateWithAgyAcp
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
