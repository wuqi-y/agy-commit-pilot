import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function cleanModelOutput(raw) {
  let text = String(raw || '').trim();
  const fenced = text.match(/^```(?:[a-zA-Z0-9_-]+)?\s*\n([\s\S]*?)\n```$/);
  if (fenced) {
    text = fenced[1].trim();
  }
  return text;
}

let cachedAgyBinary;
let cachedAgyCheckedAt = 0;

export function resolveAgyBinary({ forceRefresh = false } = {}) {
  if (!forceRefresh && cachedAgyBinary !== undefined && Date.now() - cachedAgyCheckedAt < 60_000) {
    return cachedAgyBinary;
  }

  const candidates = [
    process.env.AGY_CLI_BIN,
    join(homedir(), '.local', 'bin', 'agy'),
    '/usr/local/bin/agy',
    '/opt/homebrew/bin/agy',
    'agy'
  ].filter(Boolean);

  let found = null;
  for (const candidate of candidates) {
    if (candidate !== 'agy') {
      if (existsSync(candidate)) {
        found = candidate;
        break;
      }
      continue;
    }
    const check = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['agy'], {
      encoding: 'utf8',
      timeout: 1500
    });
    if (check.status === 0 && check.stdout.trim()) {
      found = check.stdout.trim().split(/\r?\n/)[0];
      break;
    }
  }

  cachedAgyBinary = found;
  cachedAgyCheckedAt = Date.now();
  return found;
}

export function resolveLsRuntime(dataDir) {
  if (process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN) {
    return {
      source: 'env',
      lsAddress: process.env.ANTIGRAVITY_LS_ADDRESS,
      csrfToken: process.env.ANTIGRAVITY_CSRF_TOKEN,
      appDataDir: process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity'),
      projectId: process.env.ANTIGRAVITY_PROJECT_ID || ''
    };
  }
  if (dataDir) {
    const runtimeFile = join(dataDir, 'ls-runtime.json');
    if (existsSync(runtimeFile)) {
      try {
        const parsed = JSON.parse(readFileSync(runtimeFile, 'utf8'));
        if (parsed?.lsAddress && parsed?.csrfToken) {
          return {
            source: 'sidecar-bridge',
            lsAddress: parsed.lsAddress,
            csrfToken: parsed.csrfToken,
            appDataDir: parsed.appDataDir || join(homedir(), '.gemini', 'antigravity'),
            projectId: parsed.projectId || ''
          };
        }
      } catch {
        // Ignore malformed bridge runtime file.
      }
    }
  }
  return null;
}

export function extractTextFromTranscript(transcriptContent) {
  const lines = String(transcriptContent || '').split(/\r?\n/).filter(Boolean);
  let lastModelText = '';
  for (const line of lines) {
    try {
      const item = JSON.parse(line);
      if (item?.source === 'MODEL' && typeof item.content === 'string' && item.content.trim()) {
        lastModelText = item.content.trim();
      }
    } catch {
      // Ignore malformed line while transcript is streaming.
    }
  }
  return lastModelText;
}

export async function lsRequest(lsRuntime, method, body, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const url = `http://${lsRuntime.lsAddress}/product.v1.ConversationService/${method}`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': lsRuntime.csrfToken
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`LS ${method} HTTP ${res.status}: ${txt || res.statusText}`);
  }
  return res.json();
}

export async function generateWithAppLs({
  prompt,
  model = 'flash',
  lsRuntime,
  fetchImpl = fetch,
  timeoutMs = 60000
}) {
  if (!lsRuntime?.lsAddress || !lsRuntime?.csrfToken) {
    throw new Error('未检测到运行中的 Antigravity App Language Server 凭证');
  }

  const startedAt = Date.now();
  const createBody = {
    title: '[Commit Pilot] Temp',
    model,
    tags: ['commit-pilot-ephemeral'],
    prompt: [{ text: prompt }]
  };
  if (lsRuntime.projectId && lsRuntime.projectId !== 'outside-of-project') {
    createBody.projectId = lsRuntime.projectId;
  }

  const created = await lsRequest(lsRuntime, 'CreateConversation', createBody, { fetchImpl });
  const conversationId = created?.conversation?.id;
  if (!conversationId) {
    throw new Error('Antigravity LS CreateConversation 未返回 conversation.id');
  }

  try {
    const deadline = Date.now() + timeoutMs;
    const transcriptPath = join(
      lsRuntime.appDataDir,
      'brain',
      conversationId,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    );

    let done = false;
    while (Date.now() < deadline) {
      const conv = await lsRequest(lsRuntime, 'GetConversation', { conversationId }, { fetchImpl });
      const runState = conv?.state?.runState;
      if (runState === 'RUN_STATE_IDLE') {
        done = true;
        break;
      }
      if (runState === 'RUN_STATE_CANCELLING') {
        throw new Error('Antigravity App 对话被取消');
      }
      await new Promise((r) => setTimeout(r, 450));
    }
    if (!done) {
      throw new Error(`Antigravity App LS 响应超时 (${Math.round(timeoutMs / 1000)}s)`);
    }

    // Small settle wait in case transcript flush trails state transition by a few ms.
    let output = '';
    for (let i = 0; i < 6; i++) {
      if (existsSync(transcriptPath)) {
        output = extractTextFromTranscript(readFileSync(transcriptPath, 'utf8'));
        if (output) break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    if (!output) {
      throw new Error('未能从 Antigravity App 会话记录读取生成内容');
    }

    return {
      message: cleanModelOutput(output),
      engineInfo: {
        engine: 'app-ls',
        engineLabel: 'Antigravity App (LS ConversationService)',
        protocol: 'Connect HTTP+JSON / ConversationService',
        credentialSource: lsRuntime.source,
        model,
        durationMs: Date.now() - startedAt
      }
    };
  } finally {
    await lsRequest(lsRuntime, 'DeleteConversation', { conversationId }, { fetchImpl }).catch(() => {});
  }
}

export async function generateWithAgyAcp({
  prompt,
  cwd,
  model = 'flash',
  agyBin = resolveAgyBinary(),
  spawnImpl = spawn,
  timeoutMs = 90000
}) {
  if (!agyBin) {
    throw new Error('未在 PATH 或 ~/.local/bin 中找到 agy CLI 可执行文件');
  }

  const startedAt = Date.now();
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawnImpl(agyBin, ['acp', '--disable-telemetry'], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let buffer = '';
    let stderr = '';
    let settled = false;
    let nextId = 1;
    let sessionId = '';
    let chunks = '';
    const pending = new Map();

    const finishError = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const p of pending.values()) p.reject(err);
      pending.clear();
      try { child.kill('SIGTERM'); } catch {}
      rejectPromise(err);
    };

    const finishSuccess = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill('SIGTERM'); } catch {}
      resolvePromise(result);
    };

    const timer = setTimeout(() => {
      finishError(new Error(`agy ACP 调用超时 (${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);

    const sendRpc = (method, params) =>
      new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { resolve: res, reject: rej });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => finishError(new Error(`启动 agy acp 失败: ${err.message}`)));

    child.on('close', (code) => {
      if (!settled) {
        finishError(new Error(`agy acp 提前退出 (code ${code}): ${stderr.trim()}`));
      }
    });

    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let nlIdx;
      while ((nlIdx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nlIdx).trim();
        buffer = buffer.slice(nlIdx + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }

        if (msg.id != null && pending.has(msg.id)) {
          const waiter = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) waiter.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else waiter.resolve(msg.result);
          continue;
        }

        if (msg.method === 'session/update') {
          const update = msg.params?.update;
          const kind = update?.sessionUpdate;
          if (kind === 'agent_message_chunk') {
            const text = update?.content?.text ?? update?.delta ?? '';
            if (typeof text === 'string') chunks += text;
          }
        } else if (msg.id != null && msg.method === 'session/request_permission') {
          // Commit generation must stay strictly read-only; cancel any unexpected tool permission request.
          child.stdin.write(JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { outcome: { outcome: 'cancelled' } }
          }) + '\n');
        }
      }
    });

    (async () => {
      const initRes = await sendRpc('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'agy-commit-pilot', version: '0.1.0' }
      });

      const sessionRes = await sendRpc('session/new', {
        cwd,
        mcpServers: []
      });
      sessionId = sessionRes?.sessionId;
      if (!sessionId) throw new Error('agy ACP session/new 未返回 sessionId');

      const promptRes = await sendRpc('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: prompt }]
      });

      const finalText = cleanModelOutput(chunks || promptRes?.text || '');
      if (!finalText) {
        throw new Error('agy ACP 未返回有效 Commit 内容');
      }

      finishSuccess({
        message: finalText,
        engineInfo: {
          engine: 'cli-acp',
          engineLabel: `agy CLI (ACP stdio v${initRes?.protocolVersion ?? 1})`,
          protocol: `Agent Client Protocol / ${initRes?.agentInfo?.name || 'Antigravity ACP'} ${initRes?.agentInfo?.version || ''}`.trim(),
          model: model || 'cli-default',
          durationMs: Date.now() - startedAt
        }
      });
    })().catch(finishError);
  });
}

export async function generateCommitMessage({
  prompt,
  cwd,
  engineMode = 'auto',
  model = 'flash',
  dataDir,
  appRunner = generateWithAppLs,
  acpRunner = generateWithAgyAcp
}) {
  const lsRuntime = resolveLsRuntime(dataDir);
  const agyBin = resolveAgyBinary();

  if (engineMode === 'cli-acp') {
    return acpRunner({ prompt, cwd, model, agyBin });
  }

  if (engineMode === 'app-ls') {
    return appRunner({ prompt, model, lsRuntime });
  }

  // Auto mode: prefer Antigravity App LS; fall back to agy CLI ACP if unavailable or failed.
  let fallbackReason = '';
  if (lsRuntime) {
    try {
      return await appRunner({ prompt, model, lsRuntime });
    } catch (err) {
      fallbackReason = err.message;
    }
  } else {
    fallbackReason = '未检测到当前 Antigravity App LS 运行时凭证';
  }

  const acpResult = await acpRunner({ prompt, cwd, model, agyBin });
  return {
    ...acpResult,
    engineInfo: {
      ...acpResult.engineInfo,
      fallbackFrom: 'app-ls',
      fallbackReason
    }
  };
}
