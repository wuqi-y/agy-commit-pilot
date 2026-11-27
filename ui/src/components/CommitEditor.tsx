import { Check, ClipboardCopy, GitCommit, History, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { EngineInfo, HistoryRecord, RepoState } from '../types';
import { CustomSelect } from './CustomSelect';

const SCOPE_OPTIONS = [
  { value: 'auto', label: '分析范围：自动（优先已暂存）' },
  { value: 'staged', label: '仅分析已暂存 (Staged)' },
  { value: 'all', label: '分析全部工作区改动' }
];

const COMMIT_TYPES = [
  'feat',
  'fix',
  'refactor',
  'perf',
  'docs',
  'style',
  'test',
  'build',
  'ci',
  'chore'
];

interface ParsedCommit {
  type: string;
  scope: string;
  subject: string;
  body: string;
}

function parseConventionalCommit(raw: string): ParsedCommit {
  const lines = String(raw || '').split('\n');
  const first = lines[0] || '';
  const m = first.match(/^([a-z]+)(?:\(([^)]*)\))?:\s*(.*)$/);
  const body = lines.slice(1).join('\n').replace(/^\n+/, '');
  if (!m) {
    return { type: 'feat', scope: '', subject: first, body };
  }
  return {
    type: COMMIT_TYPES.includes(m[1]) ? m[1] : 'feat',
    scope: m[2] || '',
    subject: m[3] || '',
    body
  };
}

function formatConventionalCommit(parts: ParsedCommit): string {
  const scopePart = parts.scope.trim() ? `(${parts.scope.trim()})` : '';
  const header = `${parts.type}${scopePart}: ${parts.subject.trim()}`;
  const body = parts.body.trim();
  return body ? `${header}\n\n${body}` : header;
}

interface Props {
  repoState: RepoState | null;
  message: string;
  onChangeMessage: (next: string) => void;
  scope: 'auto' | 'staged' | 'all';
  onChangeScope: (next: 'auto' | 'staged' | 'all') => void;
  generating: boolean;
  committing: boolean;
  lastEngineInfo: EngineInfo | null;
  history: HistoryRecord[];
  onGenerate: () => void;
  onCommit: (amend: boolean) => void;
  onStageAllAndGenerate: () => void;
}

export function CommitEditor({
  repoState,
  message,
  onChangeMessage,
  scope,
  onChangeScope,
  generating,
  committing,
  lastEngineInfo,
  history,
  onGenerate,
  onCommit,
  onStageAllAndGenerate
}: Props) {
  const [editMode, setEditMode] = useState<'raw' | 'structured'>('raw');
  const [copied, setCopied] = useState(false);
  const [confirmingCommit, setConfirmingCommit] = useState(false);
  const [amend, setAmend] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const parsed = useMemo(() => parseConventionalCommit(message), [message]);
  const firstLineLength = (message.split('\n')[0] || '').length;

  const stagedCount = repoState?.staged.length ?? 0;
  const totalChanges = (repoState?.staged.length ?? 0) + (repoState?.unstaged.length ?? 0) + (repoState?.untracked.length ?? 0);

  async function handleCopy() {
    if (!message.trim()) return;
    try {
      await navigator.clipboard.writeText(message);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = message;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <section className="cp-commit-panel">
      <div className="cp-row">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="cp-btn cp-btn-primary"
            disabled={generating || committing || !repoState || totalChanges === 0}
            onClick={onGenerate}
          >
            <Sparkles size={14} />
            {generating ? '正在分析 Diff 并生成...' : '生成 Commit Msg'}
          </button>

          {repoState && stagedCount === 0 && totalChanges > 0 && (
            <button
              type="button"
              className="cp-btn"
              disabled={generating || committing}
              onClick={onStageAllAndGenerate}
              title="先执行 git add -A，再分析生成 Commit"
            >
              全部暂存并生成
            </button>
          )}

          <CustomSelect
            value={scope}
            options={SCOPE_OPTIONS}
            onChange={(val) => onChangeScope(val as 'auto' | 'staged' | 'all')}
            title="选择用于 AI 分析的 Diff 范围"
            menuMinWidth={220}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div className="cp-tabs">
            <button
              type="button"
              className="cp-tab"
              data-active={editMode === 'raw' ? 'true' : 'false'}
              onClick={() => setEditMode('raw')}
            >
              预览 / 直编
            </button>
            <button
              type="button"
              className="cp-tab"
              data-active={editMode === 'structured' ? 'true' : 'false'}
              onClick={() => setEditMode('structured')}
            >
              结构化编辑
            </button>
          </div>

          <button
            type="button"
            className="cp-btn"
            onClick={() => setShowHistory((v) => !v)}
            disabled={history.length === 0}
            title="查看近期生成的 Commit 历史"
          >
            <History size={14} /> 历史 ({history.length})
          </button>
        </div>
      </div>

      {showHistory && history.length > 0 && (
        <div
          style={{
            maxHeight: 150,
            overflow: 'auto',
            border: '1px solid var(--cp-border)',
            borderRadius: 8,
            background: 'var(--cp-bg)',
            padding: 6
          }}
        >
          {history.map((item) => (
            <div
              key={item.id}
              className="cp-file-row"
              onClick={() => {
                onChangeMessage(item.message);
                setShowHistory(false);
              }}
            >
              <span className="cp-pill">{item.engine === 'app-ls' ? 'App' : 'ACP'}</span>
              <span className="cp-file-name">{item.message.split('\n')[0]}</span>
              <span className="cp-muted">{new Date(item.createdAt).toLocaleTimeString()}</span>
            </div>
          ))}
        </div>
      )}

      {editMode === 'raw' ? (
        <textarea
          className="cp-textarea"
          rows={6}
          value={message}
          onChange={(e) => onChangeMessage(e.target.value)}
          placeholder="点击「生成 Commit Msg」后将在此显示标准 Commit（支持预览与直接修改，不会自动提交）..."
        />
      ) : (
        <div style={{ display: 'grid', gap: 8 }}>
          <div className="cp-struct-grid">
            <CustomSelect
              fullWidth
              value={parsed.type}
              options={COMMIT_TYPES.map((t) => ({ value: t, label: t }))}
              onChange={(val) =>
                onChangeMessage(formatConventionalCommit({ ...parsed, type: val }))
              }
            />
            <input
              className="cp-input"
              value={parsed.scope}
              onChange={(e) =>
                onChangeMessage(formatConventionalCommit({ ...parsed, scope: e.target.value }))
              }
              placeholder="scope（如 auth）"
            />
            <input
              className="cp-input"
              value={parsed.subject}
              onChange={(e) =>
                onChangeMessage(formatConventionalCommit({ ...parsed, subject: e.target.value }))
              }
              placeholder="简洁描述核心改动"
            />
          </div>
          <textarea
            className="cp-textarea"
            rows={4}
            value={parsed.body}
            onChange={(e) =>
              onChangeMessage(formatConventionalCommit({ ...parsed, body: e.target.value }))
            }
            placeholder="- 分条说明改动目的与影响范围..."
          />
        </div>
      )}

      <div className="cp-row">
        <div className="cp-muted" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ color: firstLineLength > 72 ? 'var(--cp-warn)' : undefined }}>
            首行长度：{firstLineLength} / 72
          </span>
          {lastEngineInfo && (
            <span>
              生成引擎：{lastEngineInfo.engineLabel}
              {lastEngineInfo.fallbackFrom ? `（从 App LS 降级）` : ''}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="cp-btn"
            disabled={!message.trim()}
            onClick={handleCopy}
          >
            {copied ? <Check size={14} color="var(--cp-success)" /> : <ClipboardCopy size={14} />}
            {copied ? '已复制到剪切板' : '复制 Commit Msg'}
          </button>

          <button
            type="button"
            className="cp-btn cp-btn-success"
            disabled={!message.trim() || !repoState || (stagedCount === 0 && !amend) || committing}
            onClick={() => setConfirmingCommit(true)}
            title={stagedCount === 0 ? '请先在左侧勾选文件执行 git add 后再提交' : '预览确认后提交'}
          >
            <GitCommit size={14} />
            预览后提交 ({stagedCount})
          </button>
        </div>
      </div>

      {confirmingCommit && repoState && (
        <div className="cp-banner cp-banner-info">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span>
              确认提交到分支 <strong>{repoState.branch}</strong>（已暂存 {stagedCount} 个文件）？
            </span>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={amend}
                onChange={(e) => setAmend(e.target.checked)}
              />
              <span>--amend 修正上次提交</span>
            </label>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="cp-btn cp-btn-sm"
              disabled={committing}
              onClick={() => setConfirmingCommit(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="cp-btn cp-btn-sm cp-btn-success"
              disabled={committing}
              onClick={() => {
                setConfirmingCommit(false);
                onCommit(amend);
              }}
            >
              {committing ? '提交中...' : '确认执行 git commit'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
