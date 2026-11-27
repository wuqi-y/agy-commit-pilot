import { ExternalLink, RefreshCw, RotateCcw, Save, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { EngineAvailability, PluginConfig, PresetPrompt, UpdateInfo } from '../types';
import { CustomSelect } from './CustomSelect';

const ENGINE_OPTIONS = [
  {
    value: 'auto',
    label: '自动（推荐）',
    description: '优先使用当前 Antigravity App LS，不可用时自动降级 agy CLI ACP'
  },
  {
    value: 'app-ls',
    label: '仅使用 Antigravity App (LS ConversationService)',
    description: '复用运行中的 Antigravity App 登录态与模型额度'
  },
  {
    value: 'cli-acp',
    label: '仅使用 agy CLI (ACP stdio 协议)',
    description: '通过本地 agy acp 子进程流式分析生成'
  }
];

const MODEL_OPTIONS = [
  { value: 'flash', label: 'flash（均衡且快速，推荐）' },
  { value: 'pro', label: 'pro（深度复杂变更分析）' },
  { value: 'flash_lite', label: 'flash_lite（极速轻量）' }
];

const PROMPT_VARS = ['{{diff}}', '{{stat}}', '{{branch}}', '{{recent_commits}}', '{{files}}'];

interface Props {
  config: PluginConfig;
  presets: PresetPrompt[];
  availability: EngineAvailability;
  updateInfo: UpdateInfo;
  onClose: () => void;
  onSaveConfig: (patch: Partial<PluginConfig>) => Promise<void>;
  onCheckUpdate: () => Promise<UpdateInfo>;
  onApplyUpdate: () => Promise<{ applied: boolean; updateInfo: UpdateInfo }>;
  onOpenExternalLink?: (url: string) => void;
}

export function SettingsModal({
  config,
  presets,
  availability,
  updateInfo,
  onClose,
  onSaveConfig,
  onCheckUpdate,
  onApplyUpdate,
  onOpenExternalLink
}: Props) {
  const [tab, setTab] = useState<'prompt' | 'engine' | 'update'>('prompt');
  const [draft, setDraft] = useState<PluginConfig>({ ...config });
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [localUpdate, setLocalUpdate] = useState<UpdateInfo>(updateInfo);
  const [notice, setNotice] = useState('');

  const activePreset = presets.find((p) => p.id === draft.activePresetId) || presets[0];
  const presetOptions = useMemo(
    () => [
      ...presets.map((p) => ({ value: p.id, label: p.name, description: p.description })),
      { value: 'custom', label: '自定义 Prompt', description: '使用下方手动编辑的模板内容' }
    ],
    [presets]
  );
  const promptText =
    draft.activePresetId === 'custom' && draft.customPrompt
      ? draft.customPrompt
      : activePreset?.template || '';

  async function handleSave() {
    setSaving(true);
    setNotice('');
    try {
      await onSaveConfig({
        engineMode: draft.engineMode,
        model: draft.model,
        language: draft.language,
        activePresetId: draft.activePresetId,
        customPrompt: draft.customPrompt,
        includeRecentCommits: draft.includeRecentCommits,
        excludeLockfiles: draft.excludeLockfiles,
        maxDiffChars: draft.maxDiffChars
      });
      setNotice('配置已保存，下次生成即刻生效。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="cp-modal-backdrop" onClick={onClose}>
      <div className="cp-modal" onClick={(e) => e.stopPropagation()}>
        <div className="cp-row">
          <strong style={{ fontSize: 15 }}>Commit Pilot 配置与更新</strong>
          <button type="button" className="cp-btn cp-btn-sm" onClick={onClose}>
            <X size={14} /> 关闭
          </button>
        </div>

        <div className="cp-tabs">
          <button
            type="button"
            className="cp-tab"
            data-active={tab === 'prompt' ? 'true' : 'false'}
            onClick={() => setTab('prompt')}
          >
            Prompt 模板配置
          </button>
          <button
            type="button"
            className="cp-tab"
            data-active={tab === 'engine' ? 'true' : 'false'}
            onClick={() => setTab('engine')}
          >
            调用引擎与分析偏好
          </button>
          <button
            type="button"
            className="cp-tab"
            data-active={tab === 'update' ? 'true' : 'false'}
            onClick={() => setTab('update')}
          >
            版本与更新
          </button>
        </div>

        {tab === 'prompt' && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div className="cp-row">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="cp-muted">模板预设：</span>
                <CustomSelect
                  value={draft.activePresetId}
                  options={presetOptions}
                  onChange={(val) => setDraft({ ...draft, activePresetId: val })}
                  menuMinWidth={280}
                />
              </div>

              <button
                type="button"
                className="cp-btn cp-btn-sm"
                onClick={() =>
                  setDraft({
                    ...draft,
                    activePresetId: presets[0].id,
                    customPrompt: ''
                  })
                }
              >
                <RotateCcw size={12} /> 恢复默认 Prompt
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span className="cp-muted">可用变量（点击追加）：</span>
              {PROMPT_VARS.map((v) => (
                <button
                  key={v}
                  type="button"
                  className="cp-btn cp-btn-sm"
                  onClick={() => {
                    const base = promptText;
                    setDraft({
                      ...draft,
                      activePresetId: 'custom',
                      customPrompt: base ? `${base}\n${v}` : v
                    });
                  }}
                >
                  {v}
                </button>
              ))}
            </div>

            <textarea
              className="cp-textarea"
              rows={11}
              value={promptText}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  activePresetId: 'custom',
                  customPrompt: e.target.value
                })
              }
            />
            <div className="cp-muted">
              编辑内容会自动切换为「自定义 Prompt」；不配置或点击「恢复默认 Prompt」则始终使用标准中文详尽版。
            </div>
          </div>
        )}

        {tab === 'engine' && (
          <div style={{ display: 'grid', gap: 12 }}>
            <div style={{ display: 'grid', gap: 4 }}>
              <span style={{ fontWeight: 500 }}>AI 调用引擎策略</span>
              <CustomSelect
                fullWidth
                value={draft.engineMode}
                options={ENGINE_OPTIONS}
                onChange={(val) =>
                  setDraft({ ...draft, engineMode: val as PluginConfig['engineMode'] })
                }
              />
              <span className="cp-muted">
                当前检测：App LS {availability.appLsAvailable ? '可用' : '不可用'} | agy CLI{' '}
                {availability.agyCliAvailable ? '可用' : '不可用'}
              </span>
            </div>

            <div style={{ display: 'grid', gap: 4 }}>
              <span style={{ fontWeight: 500 }}>默认模型档位</span>
              <CustomSelect
                fullWidth
                value={draft.model}
                options={MODEL_OPTIONS}
                onChange={(val) => setDraft({ ...draft, model: val as PluginConfig['model'] })}
              />
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={draft.includeRecentCommits}
                onChange={(e) => setDraft({ ...draft, includeRecentCommits: e.target.checked })}
              />
              <span>附带最近 5 条提交记录作为仓库风格参考</span>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={draft.excludeLockfiles}
                onChange={(e) => setDraft({ ...draft, excludeLockfiles: e.target.checked })}
              />
              <span>自动过滤 package-lock.json / pnpm-lock.yaml 等锁文件冗长 Diff</span>
            </label>

            <label style={{ display: 'grid', gap: 4 }}>
              <span style={{ fontWeight: 500 }}>单次分析最大 Diff 字符数</span>
              <input
                type="number"
                className="cp-input"
                min={2000}
                max={100000}
                step={2000}
                value={draft.maxDiffChars}
                onChange={(e) =>
                  setDraft({ ...draft, maxDiffChars: Number(e.target.value) || 24000 })
                }
              />
            </label>
          </div>
        )}

        {tab === 'update' && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--cp-border)', display: 'grid', gap: 6 }}>
              <div className="cp-row">
                <div>当前运行版本：<strong>v{localUpdate.currentVersion}</strong></div>
                <span className="cp-pill">
                  {localUpdate.channel === 'local-source' ? '本地源码通道' : 'GitHub Release 在线通道'}
                </span>
              </div>
              {localUpdate.repository && (
                <div className="cp-muted">开源仓库：{localUpdate.repository}</div>
              )}
              {localUpdate.latestVersion && (
                <div>
                  最新版本：<strong>v{localUpdate.latestVersion}</strong>
                  {localUpdate.assetSize ? (
                    <span className="cp-muted"> ({(localUpdate.assetSize / 1024).toFixed(0)} KiB)</span>
                  ) : null}
                </div>
              )}
              <div>安装模式：<strong>{localUpdate.mode}</strong></div>
              {localUpdate.sourceRoot && (
                <div className="cp-muted">本地路径：{localUpdate.sourceRoot}</div>
              )}
              <div>状态：{localUpdate.reason}</div>
              {localUpdate.publishedAt && (
                <div className="cp-muted">
                  发布时间：{new Date(localUpdate.publishedAt).toLocaleString()}
                </div>
              )}
            </div>

            {localUpdate.releaseNotes && (
              <div
                style={{
                  maxHeight: 130,
                  overflow: 'auto',
                  padding: 10,
                  borderRadius: 8,
                  border: '1px solid var(--cp-border)',
                  background: 'var(--cp-bg-soft)',
                  fontSize: 12,
                  whiteSpace: 'pre-wrap'
                }}
              >
                {localUpdate.releaseNotes}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="cp-btn"
                disabled={checking || updating}
                onClick={async () => {
                  setChecking(true);
                  setNotice('');
                  try {
                    const next = await onCheckUpdate();
                    setLocalUpdate(next);
                  } finally {
                    setChecking(false);
                  }
                }}
              >
                <RefreshCw size={14} className={checking ? 'cp-spin' : ''} />{' '}
                {checking ? '正在检查 GitHub Release...' : '检查 GitHub 更新'}
              </button>

              {localUpdate.hasUpdate && (localUpdate.canAutoApply ?? localUpdate.mode === 'copy') && (
                <button
                  type="button"
                  className="cp-btn cp-btn-primary"
                  disabled={updating}
                  onClick={async () => {
                    setUpdating(true);
                    setNotice('');
                    try {
                      const res = await onApplyUpdate();
                      setLocalUpdate(res.updateInfo);
                      if (res.applied) {
                        setNotice('在线更新并校验完成！个人配置已保留，请重新打开 Commit Pilot 面板以加载新界面。');
                      }
                    } catch (err) {
                      setNotice(`更新失败：${(err as Error).message}`);
                    } finally {
                      setUpdating(false);
                    }
                  }}
                >
                  {updating
                    ? '正在下载并校验更新...'
                    : localUpdate.channel === 'local-source'
                      ? '一键同步本地构建'
                      : `下载并更新到 v${localUpdate.latestVersion || ''}`}
                </button>
              )}

              {localUpdate.releaseUrl && (
                <button
                  type="button"
                  className="cp-btn"
                  onClick={() => {
                    if (onOpenExternalLink) {
                      onOpenExternalLink(localUpdate.releaseUrl!);
                    } else {
                      window.open(localUpdate.releaseUrl, '_blank', 'noopener,noreferrer');
                    }
                  }}
                >
                  <ExternalLink size={13} /> 查看 GitHub Release
                </button>
              )}
            </div>
          </div>
        )}

        {notice && <div className="cp-banner cp-banner-success">{notice}</div>}

        <div className="cp-row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="cp-btn" onClick={onClose}>
            取消
          </button>
          <button type="button" className="cp-btn cp-btn-primary" disabled={saving} onClick={handleSave}>
            <Save size={14} /> {saving ? '保存中...' : '保存配置'}
          </button>
        </div>
      </div>
    </div>
  );
}
