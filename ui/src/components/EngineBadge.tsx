import { Cpu, Info, X } from 'lucide-react';
import { useState } from 'react';
import type { EngineAvailability, EngineInfo, PluginConfig } from '../types';

interface Props {
  config: PluginConfig;
  availability: EngineAvailability;
  lastEngineInfo: EngineInfo | null;
}

export function EngineBadge({ config, availability, lastEngineInfo }: Props) {
  const [open, setOpen] = useState(false);

  const activeModeLabel = (() => {
    if (lastEngineInfo) {
      const tag = lastEngineInfo.engine === 'app-ls' ? 'Antigravity App' : 'agy CLI ACP';
      const fallbackTag = lastEngineInfo.fallbackFrom ? ' (降级)' : '';
      return `${tag}${fallbackTag} | ${lastEngineInfo.model} | ${(lastEngineInfo.durationMs / 1000).toFixed(1)}s`;
    }
    if (config.engineMode === 'cli-acp') return '预设引擎: agy CLI (ACP)';
    if (config.engineMode === 'app-ls') return '预设引擎: Antigravity App';
    if (availability.appLsAvailable) return '就绪: Antigravity App (LS)';
    if (availability.agyCliAvailable) return '就绪: agy CLI (ACP 降级)';
    return '未检测到可用引擎';
  })();

  const dotClass = lastEngineInfo
    ? lastEngineInfo.engine === 'app-ls'
      ? 'cp-dot cp-dot-app'
      : 'cp-dot cp-dot-acp'
    : availability.appLsAvailable
      ? 'cp-dot cp-dot-app'
      : availability.agyCliAvailable
        ? 'cp-dot cp-dot-acp'
        : 'cp-dot cp-dot-warn';

  return (
    <>
      <button
        type="button"
        className="cp-pill cp-pill-button"
        onClick={() => setOpen(true)}
        title="点击查看 Commit 生成引擎与调用原理"
      >
        <span className={dotClass} />
        <Cpu size={13} />
        <span>{activeModeLabel}</span>
        <Info size={12} />
      </button>

      {open && (
        <div className="cp-modal-backdrop" onClick={() => setOpen(false)}>
          <div className="cp-modal" onClick={(e) => e.stopPropagation()}>
            <div className="cp-row">
              <strong style={{ fontSize: 15 }}>AI 引擎调用原理与实时状态</strong>
              <button type="button" className="cp-btn cp-btn-sm" onClick={() => setOpen(false)}>
                <X size={14} /> 关闭
              </button>
            </div>

            <div className="cp-banner cp-banner-info">
              <span>
                调度策略：<strong>
                  {config.engineMode === 'auto'
                    ? '自动（优先当前 Antigravity App，不可用时降级 agy CLI ACP）'
                    : config.engineMode === 'app-ls'
                      ? '仅使用 Antigravity App Language Server'
                      : '仅使用 agy CLI (ACP 协议)'}
                </strong>
              </span>
            </div>

            <div style={{ display: 'grid', gap: 10 }}>
              <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--cp-border)' }}>
                <div className="cp-row">
                  <strong>1. Antigravity App 引擎 (首选)</strong>
                  <span className="cp-pill">
                    <span className={availability.appLsAvailable ? 'cp-dot cp-dot-app' : 'cp-dot cp-dot-warn'} />
                    {availability.appLsAvailable ? `可用 (${availability.appLsSource})` : '未检测到 LS 凭证'}
                  </span>
                </div>
                <p className="cp-muted" style={{ margin: '6px 0 0' }}>
                  通过本地 Language Server 的 Connect HTTP+JSON 接口
                  <code> /product.v1.ConversationService/CreateConversation </code>
                  直接复用当前 Antigravity App 登录态与模型额度生成分析结果，随后自动调用
                  <code> DeleteConversation </code>
                  清理临时会话，不污染你的历史对话列表。
                </p>
              </div>

              <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--cp-border)' }}>
                <div className="cp-row">
                  <strong>2. agy CLI ACP 协议引擎 (降级 / 可选)</strong>
                  <span className="cp-pill">
                    <span className={availability.agyCliAvailable ? 'cp-dot cp-dot-acp' : 'cp-dot cp-dot-warn'} />
                    {availability.agyCliAvailable ? `已就绪 (${availability.agyBinPath})` : '未找到 agy CLI'}
                  </span>
                </div>
                <p className="cp-muted" style={{ margin: '6px 0 0' }}>
                  拉起 <code>agy acp --disable-telemetry</code> 子进程，通过标准 Agent Client Protocol (ACP)
                  stdio JSON-RPC 2.0 依次执行 <code>initialize</code> / <code>session/new</code> / <code>session/prompt</code>，
                  仅在内存流式接收文本并拒绝一切写入工具请求。
                </p>
              </div>

              {lastEngineInfo && (
                <div style={{ padding: 12, borderRadius: 8, background: 'var(--cp-bg-soft)', border: '1px solid var(--cp-border)' }}>
                  <strong>最近一次生成详情</strong>
                  <div className="cp-muted" style={{ marginTop: 6, display: 'grid', gap: 4 }}>
                    <div>实际使用引擎：{lastEngineInfo.engineLabel}</div>
                    <div>调用协议：{lastEngineInfo.protocol}</div>
                    <div>模型与耗时：{lastEngineInfo.model} / {lastEngineInfo.durationMs} ms</div>
                    <div>分析范围：{lastEngineInfo.effectiveScope === 'staged' ? '仅已暂存 (Staged)' : '工作区全量改动'}（{lastEngineInfo.analyzedFiles ?? 0} 个文件{lastEngineInfo.diffTruncated ? '，长 Diff 已安全截断' : ''}）</div>
                    {lastEngineInfo.fallbackReason && (
                      <div style={{ color: 'var(--cp-warn)' }}>
                        触发降级原因：{lastEngineInfo.fallbackReason}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
