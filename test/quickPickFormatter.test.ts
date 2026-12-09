import { describe, expect, it } from 'vitest';
import {
  extractModelFamily,
  formatModelRows,
  formatStatusBarPools,
  groupModelsBySharedPool,
} from '../src/domain/quickPickFormatter.js';
import type { ModelQuotaItem } from '../src/domain/quotaParser.js';

describe('quickPickFormatter (shared pool grouping & individual mode)', () => {
  const nowMs = Date.parse('2026-12-08T10:00:00Z');

  const sample20LikeModels: ModelQuotaItem[] = [
    {
      label: 'Gemini 4 Neon (High)',
      modelId: 'gemini-4-neon-high',
      isRecommended: true,
      remainingFraction: 0.39836472,
      remainingPercent: 40,
      resetTime: '2026-12-08T13:30:00Z',
      health: 'healthy',
    },
    {
      label: 'Gemini 4 Neon (Low)',
      modelId: 'gemini-4-neon-low',
      isRecommended: true,
      remainingFraction: 0.39836472,
      remainingPercent: 40,
      resetTime: '2026-12-08T13:30:00Z',
      health: 'healthy',
    },
    {
      label: 'Gemini 4 Carbon (High)',
      modelId: 'gemini-4-carbon-high',
      isRecommended: true,
      remainingFraction: 0.39836472,
      remainingPercent: 40,
      resetTime: '2026-12-08T13:30:00Z',
      health: 'healthy',
    },
    {
      label: 'Gemini 4 Hydrogen (Medium)',
      modelId: 'gemini-4-hydrogen-medium',
      isRecommended: true,
      remainingFraction: 0.39836472,
      remainingPercent: 40,
      resetTime: '2026-12-08T13:30:00Z',
      health: 'healthy',
    },
    {
      label: 'Orchestrator (Neon)',
      modelId: 'gemini-pro-orchestrator-neon',
      isRecommended: true,
      remainingFraction: 0.39836472,
      remainingPercent: 40,
      resetTime: '2026-12-08T13:30:00Z',
      health: 'healthy',
    },
    {
      label: 'Claude Opus 5.5 (High)',
      modelId: 'claude-opus-5-5-high',
      isRecommended: true,
      remainingFraction: 1,
      remainingPercent: 100,
      resetTime: '2026-12-08T14:45:00Z',
      health: 'healthy',
    },
    {
      label: 'Claude Sonnet 5.5 (Medium)',
      modelId: 'claude-sonnet-5-5-medium',
      isRecommended: true,
      remainingFraction: 1,
      remainingPercent: 100,
      resetTime: '2026-12-08T14:45:00Z',
      health: 'healthy',
    },
  ];

  it('extractModelFamily で思考レベル接尾辞や Orchestrator バリアントを正規化する', () => {
    expect(extractModelFamily('Gemini 4 Neon (XHigh)')).toBe('Gemini 4 Neon');
    expect(extractModelFamily('Orchestrator (Carbon)')).toBe('Orchestrator');
    expect(extractModelFamily('Claude Opus 5.5 (Low)')).toBe('Claude Opus 5.5');
  });

  it('デフォルトの grouped モードでは、同一残量・同一リセット時刻のモデル群を共有プール単位にまとめ内訳を表示する（Gemini とそれ以外は必ず分離する）', () => {
    const groups = groupModelsBySharedPool(sample20LikeModels);
    expect(groups).toHaveLength(3);

    const rows = formatModelRows(sample20LikeModels, nowMs, 'grouped');
    expect(rows).toEqual([
      {
        label: '$(pass) Gemini 4',
        description: '████░░░░░░  40%   •   あと 3h 30m',
        detail: '   共有枠 (4モデル): Gemini 4 (Neon, Carbon, Hydrogen)',
      },
      {
        label: '$(pass) Orchestrator',
        description: '████░░░░░░  40%   •   あと 3h 30m',
      },
      {
        label: '$(pass) Claude 5.5',
        description: '██████████ 100%   •   あと 4h 45m',
        detail: '   共有枠 (2モデル): Claude 5.5 (Opus, Sonnet)',
      },
    ]);
    expect('alwaysShow' in (rows[0] ?? {})).toBe(false);
  });

  it('残量とリセット時刻が一致していても Gemini モデルとそれ以外のモデルは必ず別グループに分かれる', () => {
    const sameBucketModels: ModelQuotaItem[] = [
      {
        label: 'Gemini 4 Neon (High)',
        modelId: 'gemini-4-neon-high',
        isRecommended: true,
        remainingFraction: 1,
        remainingPercent: 100,
        resetTime: '2026-12-08T15:00:00Z',
        health: 'healthy',
      },
      {
        label: 'Claude Opus 5.5 (High)',
        modelId: 'claude-opus-5-5-high',
        isRecommended: true,
        remainingFraction: 1,
        remainingPercent: 100,
        resetTime: '2026-12-08T15:00:00Z',
        health: 'healthy',
      },
    ];

    const groups = groupModelsBySharedPool(sameBucketModels);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.poolTitle).toBe('Gemini 4 Neon');
    expect(groups[1]?.poolTitle).toBe('Claude Opus 5.5');
  });

  it('将来特定モデル（例: Claude Opus）が別バケット（別残量または別リセット時刻）に分かれた場合は自動的に別行に分離する', () => {
    const splitModels: ModelQuotaItem[] = [
      {
        label: 'Claude Opus 5.5 (High)',
        modelId: 'claude-opus-5-5-high',
        isRecommended: true,
        remainingFraction: 0.25,
        remainingPercent: 25,
        resetTime: '2026-12-08T12:00:00Z',
        health: 'healthy',
      },
      {
        label: 'Claude Sonnet 5.5 (High)',
        modelId: 'claude-sonnet-5-5-high',
        isRecommended: true,
        remainingFraction: 0.9,
        remainingPercent: 90,
        resetTime: '2026-12-08T14:00:00Z',
        health: 'healthy',
      },
    ];

    const rows = formatModelRows(splitModels, nowMs, 'grouped');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.label).toBe('$(pass) Claude Opus 5.5');
    expect(rows[1]?.label).toBe('$(pass) Claude Sonnet 5.5');
  });

  it('individual モードを指定した場合は全モデルを1件ずつ個別に整形する', () => {
    const rows = formatModelRows(sample20LikeModels, nowMs, 'individual');
    expect(rows).toHaveLength(sample20LikeModels.length);
    expect(rows[0]).toEqual({
      label: '$(pass) Gemini 4 Neon (High)',
      description: '████░░░░░░  40%   •   あと 3h 30m',
    });
  });

  it('formatStatusBarPools でグループごとに短縮名と消費量に応じたアイコンを生成する', () => {
    const models: ModelQuotaItem[] = [
      {
        label: 'Gemini 4 Neon (High)',
        modelId: 'gemini-4-neon-high',
        isRecommended: true,
        remainingFraction: 0.4,
        remainingPercent: 40,
        resetTime: '2026-12-08T13:30:00Z',
        health: 'healthy',
      },
      {
        label: 'Orchestrator (Neon)',
        modelId: 'gemini-pro-orchestrator-neon',
        isRecommended: true,
        remainingFraction: 0.15,
        remainingPercent: 15,
        resetTime: '2026-12-08T13:30:00Z',
        health: 'warning',
      },
      {
        label: 'Claude Opus 5.5 (High)',
        modelId: 'claude-opus-5-5-high',
        isRecommended: true,
        remainingFraction: 0,
        remainingPercent: 0,
        resetTime: '2026-12-08T14:45:00Z',
        health: 'exhausted',
      },
    ];

    const items = formatStatusBarPools(models);
    expect(items).toEqual([
      {
        text: '$(pass) G:40%',
        tooltip: 'Gemini 4 Neon: 40%',
        health: 'healthy',
      },
      {
        text: '$(warning) O:15%',
        tooltip: 'Orchestrator: 15%',
        health: 'warning',
      },
      {
        text: '$(error) C:0%',
        tooltip: 'Claude Opus 5.5: 0%',
        health: 'exhausted',
      },
    ]);
  });
});
