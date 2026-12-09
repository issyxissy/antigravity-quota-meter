/**
 * クォータの復活（リセット）時刻と残量割合から、「あと Xh Ym」形式の表示文字列を生成する。
 */
export function formatResetCountdown(
  resetTimeIso: string | undefined,
  nowMs: number,
  remainingPercent?: number,
): string {
  if (!resetTimeIso || resetTimeIso.trim() === '') {
    if (remainingPercent !== undefined && remainingPercent >= 100) {
      return '満タン';
    }
    return '復活時刻不明';
  }

  const targetMs = Date.parse(resetTimeIso);
  if (!Number.isFinite(targetMs)) {
    return '復活時刻不明';
  }

  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    return 'リセット済';
  }

  if (diffMs < 60_000) {
    return 'あと 1m 未満';
  }

  const totalMinutes = Math.floor(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours === 0) {
    return `あと ${minutes}m`;
  }

  return `あと ${hours}h ${minutes}m`;
}

/**
 * 0〜100 のパーセンテージから 10 段階の視覚的プログレスバー文字列を生成する。
 */
export function formatProgressBar(percent: number, width = 10): string {
  const clamped = Math.max(0, Math.min(100, percent));
  const safeWidth = Math.max(1, Math.floor(width));
  const filledCount = Math.round((clamped / 100) * safeWidth);
  const emptyCount = Math.max(0, safeWidth - filledCount);
  return `${'█'.repeat(filledCount)}${'░'.repeat(emptyCount)}`;
}
