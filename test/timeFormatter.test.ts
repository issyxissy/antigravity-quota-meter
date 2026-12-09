import { describe, expect, it } from 'vitest';
import { formatProgressBar, formatResetCountdown } from '../src/domain/timeFormatter.js';

describe('formatResetCountdown', () => {
  const baseNow = Date.parse('2026-12-08T10:00:00Z');

  it('1時間以上の残り時間を「あと Xh Ym」で返す', () => {
    const reset = '2026-12-08T12:15:30Z';
    expect(formatResetCountdown(reset, baseNow)).toBe('あと 2h 15m');
  });

  it('ちょうどN時間の場合は「あと Nh 0m」で返す', () => {
    const reset = '2026-12-08T15:00:00Z';
    expect(formatResetCountdown(reset, baseNow)).toBe('あと 5h 0m');
  });

  it('24時間を超える場合も総時間数「あと Xh Ym」で返す', () => {
    const reset = '2026-12-09T13:05:00Z';
    expect(formatResetCountdown(reset, baseNow)).toBe('あと 27h 5m');
  });

  it('1時間未満・1分以上の場合は「あと Ym」で返す', () => {
    const reset = '2026-12-08T10:42:59Z';
    expect(formatResetCountdown(reset, baseNow)).toBe('あと 42m');
  });

  it('1分未満（正の残り時間）の場合は「あと 1m 未満」を返す', () => {
    const reset = '2026-12-08T10:00:45Z';
    expect(formatResetCountdown(reset, baseNow)).toBe('あと 1m 未満');
  });

  it('現在時刻と同じまたは過去時刻の場合はマイナスにならず「リセット済」を返す', () => {
    expect(formatResetCountdown('2026-12-08T10:00:00Z', baseNow)).toBe('リセット済');
    expect(formatResetCountdown('2026-12-08T08:30:00Z', baseNow)).toBe('リセット済');
  });

  it('resetTimeが未設定で残量100%の場合は「満タン」を返す', () => {
    expect(formatResetCountdown(undefined, baseNow, 100)).toBe('満タン');
    expect(formatResetCountdown('', baseNow, 100)).toBe('満タン');
  });

  it('resetTimeが未設定または不正文字列の場合は「復活時刻不明」を返す', () => {
    expect(formatResetCountdown(undefined, baseNow, 50)).toBe('復活時刻不明');
    expect(formatResetCountdown('invalid-date', baseNow, 100)).toBe('復活時刻不明');
  });
});

describe('formatProgressBar', () => {
  it('0%, 50%, 100% および範囲外値を正しく10文字のバーにフォーマットする', () => {
    expect(formatProgressBar(100)).toBe('██████████');
    expect(formatProgressBar(80)).toBe('████████░░');
    expect(formatProgressBar(50)).toBe('█████░░░░░');
    expect(formatProgressBar(0)).toBe('░░░░░░░░░░');
    expect(formatProgressBar(-20)).toBe('░░░░░░░░░░');
    expect(formatProgressBar(150)).toBe('██████████');
  });
});
