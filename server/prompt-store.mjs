import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_ZH_PROMPT = `你是一个资深软件工程师与代码变更分析专家。请仔细阅读下面提供的 Git 仓库变更信息与代码 Diff，从业务意图、核心逻辑改动、边界处理与影响范围四个维度进行准确分析，并生成一条标准、规范、信息密度高的 Git Commit Message。

必须严格遵守以下规范：
1. 采用 Conventional Commits 格式：
   <type>(<scope>): <subject>

   <body - 分条详述具体改动与业务原因>

   <footer - 可选，如影响范围或破坏性变更说明>
2. type 必须从以下英文类型中选择：feat、fix、refactor、perf、docs、style、test、build、ci、chore。
3. scope 使用简洁英文模块名（可选但建议填写）；subject 用中文简洁概括核心变更（建议不超过 50 字，末尾不加句号）。
4. body 使用 "-" 分条列出关键技术改动和业务目的，不要逐行复述代码，要提炼意图与影响。
5. 严禁调用任何工具、严禁执行 git commit、严禁编造未在 Diff 中出现的改动。
6. 仅输出最终的纯文本 Commit Message，不要包含 Markdown 代码块标记（例如 \`\`\`）或任何额外解释文字。

当前分支：{{branch}}
变更统计：
{{stat}}

近期提交风格参考：
{{recent_commits}}

代码 Diff 内容：
{{diff}}`;

export const PRESET_PROMPTS = [
  {
    id: 'zh-detailed',
    name: '标准中文详尽版（默认）',
    description: '英文 Conventional Commit type/scope + 中文标题与分条业务详述',
    language: 'zh-CN',
    template: DEFAULT_ZH_PROMPT
  },
  {
    id: 'en-concise',
    name: 'English Conventional (Concise)',
    description: 'Standard English subject with concise bullet points explaining why & impact',
    language: 'en',
    template: `You are a senior software engineer. Analyze the provided Git diff and produce a clean, accurate Conventional Commit message.

Rules:
1. Format:
   <type>(<scope>): <imperative subject under 72 chars>

   - <bullet points explaining key changes, intent, and impact>
2. Allowed types: feat, fix, refactor, perf, docs, style, test, build, ci, chore.
3. Do NOT run any tools or execute git commit. Do NOT invent changes outside the diff.
4. Output ONLY the plain-text commit message with NO markdown code fences or extra commentary.

Branch: {{branch}}
Diff Stat:
{{stat}}

Recent commits:
{{recent_commits}}

Git Diff:
{{diff}}`
  },
  {
    id: 'one-liner',
    name: '极简单行版',
    description: '仅输出单行 Conventional Commit 标题，适合日常快速小改动',
    language: 'zh-CN',
    template: `请根据以下 Git Diff 生成一条极简的单行 Conventional Commit 标题。
格式要求：<type>(<scope>): <不超过50字的中文摘要>
allowed types: feat, fix, refactor, perf, docs, style, test, build, ci, chore。
只输出这一行纯文本，不要换行、不要代码块、不要任何解释。

分支：{{branch}}
统计：
{{stat}}

Diff：
{{diff}}`
  }
];

export const DEFAULT_CONFIG = {
  engineMode: 'auto', // 'auto' | 'app-ls' | 'cli-acp'
  model: 'flash',     // 'flash' | 'pro' | 'flash_lite'
  language: 'zh-CN',
  activePresetId: 'zh-detailed',
  customPrompt: '',
  includeRecentCommits: true,
  excludeLockfiles: true,
  maxDiffChars: 24000,
  recentRepos: [],
  history: []
};

export function resolveDataDir(cliDataDir) {
  if (cliDataDir) return cliDataDir;
  if (process.env.PLUGIN_DATA) return process.env.PLUGIN_DATA;
  const appData = process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity');
  return join(appData, 'plugin_data', 'agy-commit-pilot');
}

export function atomicWriteJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = join(dirname(filePath), `.tmp-${randomUUID()}.json`);
  try {
    writeFileSync(tempPath, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    renameSync(tempPath, filePath);
  } finally {
    try {
      if (existsSync(tempPath)) unlinkSync(tempPath);
    } catch {
      // Ignore temp cleanup failure.
    }
  }
}

const MAX_HISTORY_PER_REPO = 20;
const MAX_HISTORY_TOTAL = 120;

export function trimPerRepoHistory(history = [], maxPerRepo = MAX_HISTORY_PER_REPO, maxTotal = MAX_HISTORY_TOTAL) {
  const counts = new Map();
  const kept = [];
  for (const item of history) {
    if (!item || typeof item !== 'object') continue;
    const key = item.repoPath || '__global__';
    const currentCount = counts.get(key) || 0;
    if (currentCount >= maxPerRepo) continue;
    counts.set(key, currentCount + 1);
    kept.push(item);
    if (kept.length >= maxTotal) break;
  }
  return kept;
}

export class PromptStore {
  constructor(dataDir) {
    this.dataDir = resolveDataDir(dataDir);
    this.configPath = join(this.dataDir, 'config.json');
  }

  getConfig() {
    let raw = {};
    if (existsSync(this.configPath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.configPath, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          raw = parsed;
        }
      } catch {
        raw = {};
      }
    }
    return {
      ...DEFAULT_CONFIG,
      ...raw,
      recentRepos: Array.isArray(raw.recentRepos) ? raw.recentRepos.filter(Boolean).slice(0, 12) : [],
      history: Array.isArray(raw.history) ? trimPerRepoHistory(raw.history) : []
    };
  }

  saveConfig(patch = {}) {
    const current = this.getConfig();
    const next = {
      ...current,
      ...patch
    };
    if (!['auto', 'app-ls', 'cli-acp'].includes(next.engineMode)) {
      next.engineMode = DEFAULT_CONFIG.engineMode;
    }
    if (!['flash', 'pro', 'flash_lite'].includes(next.model)) {
      next.model = DEFAULT_CONFIG.model;
    }
    if (typeof next.maxDiffChars !== 'number' || next.maxDiffChars < 2000 || next.maxDiffChars > 100000) {
      next.maxDiffChars = DEFAULT_CONFIG.maxDiffChars;
    }
    next.recentRepos = [...new Set((next.recentRepos || []).filter(Boolean))].slice(0, 12);
    next.history = trimPerRepoHistory(next.history || []);
    atomicWriteJson(this.configPath, next);
    return next;
  }

  rememberRepo(repoPath) {
    if (!repoPath) return this.getConfig();
    const current = this.getConfig();
    const recentRepos = [repoPath, ...current.recentRepos.filter((p) => p !== repoPath)].slice(0, 12);
    return this.saveConfig({ recentRepos });
  }

  appendHistory(entry) {
    const current = this.getConfig();
    const record = {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      ...entry
    };
    const history = trimPerRepoHistory([record, ...current.history]);
    this.saveConfig({ history });
    return record;
  }

  resolvePromptTemplate(config = this.getConfig()) {
    if (config.activePresetId === 'custom' && typeof config.customPrompt === 'string' && config.customPrompt.trim()) {
      return config.customPrompt;
    }
    const preset = PRESET_PROMPTS.find((p) => p.id === config.activePresetId) || PRESET_PROMPTS[0];
    return preset.template;
  }

  renderPrompt(template, vars) {
    const replacements = {
      '{{branch}}': vars.branch || 'HEAD',
      '{{stat}}': vars.stat || '(无统计信息)',
      '{{files}}': vars.files || '(无变更文件)',
      '{{recent_commits}}': vars.recentCommits || '(无近期提交记录)',
      '{{language}}': vars.language || 'zh-CN',
      '{{diff}}': vars.diff || ''
    };
    let output = template;
    for (const [token, value] of Object.entries(replacements)) {
      output = output.split(token).join(value);
    }
    if (!template.includes('{{diff}}') && vars.diff) {
      output += `\n\nGit Diff:\n${vars.diff}`;
    }
    return output;
  }
}
