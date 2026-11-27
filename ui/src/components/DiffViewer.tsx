import { FileCode2, Minus, Plus } from 'lucide-react';
import type { GitFileItem, RepoState } from '../types';

interface Props {
  repoState: RepoState | null;
  selectedFile: GitFileItem | null;
  diffText: string;
  loadingDiff: boolean;
  busy: boolean;
  onStageFiles: (paths: string[]) => void;
  onUnstageFiles: (paths: string[]) => void;
}

function classifyLine(line: string): 'add' | 'del' | 'hunk' | 'meta' | 'ctx' {
  if (line.startsWith('@@')) return 'hunk';
  if (
    line.startsWith('diff --git') ||
    line.startsWith('index ') ||
    line.startsWith('--- ') ||
    line.startsWith('+++ ') ||
    line.startsWith('new file mode') ||
    line.startsWith('deleted file mode')
  ) {
    return 'meta';
  }
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  return 'ctx';
}

export function DiffViewer({
  repoState,
  selectedFile,
  diffText,
  loadingDiff,
  busy,
  onStageFiles,
  onUnstageFiles
}: Props) {
  if (!selectedFile) {
    return (
      <section className="cp-diff-panel">
        <div className="cp-pane-head">
          <span>Diff 预览</span>
          {repoState?.headSha && (
            <span className="cp-muted">
              HEAD: {repoState.headSha} {repoState.headSubject}
            </span>
          )}
        </div>
        <div className="cp-diff-body">
          <div className="cp-empty">
            <FileCode2 size={24} style={{ opacity: 0.5, marginBottom: 6 }} />
            <div>点击左侧任意文件即可预览代码 Diff，或直接点击下方「生成 Commit Msg」分析变更。</div>
          </div>
        </div>
      </section>
    );
  }

  const isStaged = selectedFile.scope === 'staged';
  const lines = diffText ? diffText.split('\n') : [];

  return (
    <section className="cp-diff-panel">
      <div className="cp-pane-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <FileCode2 size={14} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {selectedFile.path}
          </span>
          <span className="cp-pill">
            {isStaged ? 'Staged' : selectedFile.scope === 'untracked' ? 'Untracked' : 'Unstaged'}
          </span>
        </div>

        <button
          type="button"
          className="cp-btn cp-btn-sm"
          disabled={busy}
          onClick={() =>
            isStaged ? onUnstageFiles([selectedFile.path]) : onStageFiles([selectedFile.path])
          }
        >
          {isStaged ? <Minus size={12} /> : <Plus size={12} />}
          {isStaged ? '取消暂存' : 'git add 此文件'}
        </button>
      </div>

      <div className="cp-diff-body">
        {loadingDiff ? (
          <div className="cp-empty">正在读取 Diff...</div>
        ) : lines.length === 0 ? (
          <div className="cp-empty">该文件无文本 Diff 内容（可能为空文件或仅模式变更）</div>
        ) : (
          lines.map((line, idx) => (
            <div key={idx} className="cp-diff-line" data-kind={classifyLine(line)}>
              {line || ' '}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
