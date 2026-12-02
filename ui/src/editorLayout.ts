export const DEFAULT_EDITOR_HEIGHT = 320;
export const MIN_EDITOR_HEIGHT = 180;
export const MIN_DIFF_HEIGHT = 130;
export const SPLITTER_HEIGHT = 6;
export const TEXTAREA_SCROLL_BUFFER = 6;

export function computeAutoEditorHeight(
  desiredPanelHeight: number,
  workspaceHeight: number,
  hasMessage: boolean
): number {
  const hardMax =
    workspaceHeight > 0
      ? Math.max(MIN_EDITOR_HEIGHT, workspaceHeight - MIN_DIFF_HEIGHT - SPLITTER_HEIGHT)
      : Math.max(DEFAULT_EDITOR_HEIGHT, Math.ceil(desiredPanelHeight));
  const autoMax =
    workspaceHeight > 0
      ? Math.max(
          Math.min(DEFAULT_EDITOR_HEIGHT, hardMax),
          Math.min(hardMax, Math.round(workspaceHeight * 0.78))
        )
      : hardMax;
  const baseTarget = hasMessage
    ? Math.max(DEFAULT_EDITOR_HEIGHT, Math.ceil(desiredPanelHeight))
    : DEFAULT_EDITOR_HEIGHT;
  return Math.max(MIN_EDITOR_HEIGHT, Math.min(autoMax, baseTarget));
}

export function clampManualEditorHeight(nextHeight: number, workspaceHeight: number): number {
  const hardMax =
    workspaceHeight > 0
      ? Math.max(MIN_EDITOR_HEIGHT, workspaceHeight - MIN_DIFF_HEIGHT - SPLITTER_HEIGHT)
      : Math.max(MIN_EDITOR_HEIGHT, nextHeight);
  return Math.max(MIN_EDITOR_HEIGHT, Math.min(hardMax, Math.round(nextHeight)));
}
