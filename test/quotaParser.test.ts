import { describe, expect, it } from 'vitest';
import {
  parseGetUserStatusResponse,
  reclassifyQuotaSummary,
} from '../src/domain/quotaParser.js';

describe('parseGetUserStatusResponse', () => {
  const nowMs = Date.parse('2026-12-08T10:00:00Z');

  it('正常なGetUserStatusレスポンスからモデル一覧・残量・推奨ソート順を抽出する', () => {
    const payload = {
      userStatus: {
        cascadeModelConfigData: {
          clientModelSorts: [
            {
              name: 'Recommended',
              groups: [{ modelLabels: ['Gemini Pro', 'Claude Sonnet'] }],
            },
          ],
          clientModelConfigs: [
            {
              label: 'Claude Sonnet',
              modelId: 'claude-sonnet',
              isRecommended: true,
              tagTitle: 'New',
              quotaInfo: {
                remainingFraction: 0.15,
                resetTime: '2026-12-08T12:30:00Z',
              },
            },
            {
              label: 'Gemini Pro',
              modelId: 'gemini-pro',
              isRecommended: true,
              quotaInfo: {
                remainingFraction: 0.8,
                resetTime: '2026-12-08T14:00:00Z',
              },
            },
          ],
        },
      },
    };

    const summary = parseGetUserStatusResponse(payload, {
      warningThresholdPercent: 20,
      nowMs,
    });

    expect(summary.models).toHaveLength(2);
    expect(summary.models[0]?.label).toBe('Gemini Pro');
    expect(summary.models[0]?.remainingPercent).toBe(80);
    expect(summary.models[0]?.health).toBe('healthy');

    expect(summary.models[1]?.label).toBe('Claude Sonnet');
    expect(summary.models[1]?.remainingPercent).toBe(15);
    expect(summary.models[1]?.health).toBe('warning');

    expect(summary.lowestPercent).toBe(15);
    expect(summary.overallHealth).toBe('warning');
  });

  it('remainingFraction が 0（falsy）または protobuf default 省略された場合も 0% (exhausted) として扱う', () => {
    const payload = {
      userStatus: {
        cascadeModelConfigData: {
          clientModelConfigs: [
            {
              label: 'Model Zero Explicit',
              quotaInfo: {
                remainingFraction: 0,
                resetTime: '2026-12-08T11:00:00Z',
              },
            },
            {
              label: 'Model Zero Omitted',
              quotaInfo: {
                resetTime: '2026-12-08T11:30:00Z',
              },
            },
          ],
        },
      },
    };

    const summary = parseGetUserStatusResponse(payload, { nowMs });
    expect(summary.models).toHaveLength(2);
    expect(summary.models[0]?.remainingPercent).toBe(0);
    expect(summary.models[0]?.health).toBe('exhausted');
    expect(summary.models[1]?.remainingPercent).toBe(0);
    expect(summary.models[1]?.health).toBe('exhausted');
    expect(summary.lowestPercent).toBe(0);
    expect(summary.overallHealth).toBe('exhausted');
  });

  it('ごくわずかに残量がある場合（例: 0.002）は 0% に丸めず 1% とする', () => {
    const payload = {
      userStatus: {
        cascadeModelConfigData: {
          clientModelConfigs: [
            {
              label: 'Tiny Fraction Model',
              quotaInfo: {
                remainingFraction: 0.002,
                resetTime: '2026-12-08T11:00:00Z',
              },
            },
          ],
        },
      },
    };

    const summary = parseGetUserStatusResponse(payload, { nowMs });
    expect(summary.models[0]?.remainingPercent).toBe(1);
    expect(summary.models[0]?.health).toBe('warning');
  });

  it('不正なペイロードや空配列でも例外を投げず空サマリを返す', () => {
    expect(parseGetUserStatusResponse(null).models).toEqual([]);
    expect(parseGetUserStatusResponse('invalid').models).toEqual([]);
    expect(parseGetUserStatusResponse({ userStatus: {} }).models).toEqual([]);
    expect(
      parseGetUserStatusResponse({
        userStatus: {
          cascadeModelConfigData: {
            clientModelConfigs: [null, { label: 'NoQuota' }, { quotaInfo: {} }],
          },
        },
      }).models,
    ).toEqual([]);
  });

  it('reclassifyQuotaSummary で warningThresholdPercent 変更時にキャッシュ済みサマリを即座に再分類できる', () => {
    const payload = {
      userStatus: {
        cascadeModelConfigData: {
          clientModelConfigs: [
            {
              label: 'Gemini Pro',
              quotaInfo: {
                remainingFraction: 0.35,
                resetTime: '2026-12-08T14:00:00Z',
              },
            },
          ],
        },
      },
    };

    const initial = parseGetUserStatusResponse(payload, {
      warningThresholdPercent: 20,
      nowMs,
    });
    expect(initial.overallHealth).toBe('healthy');
    expect(initial.models[0]?.health).toBe('healthy');

    // しきい値を 40% に引き上げると即座に warning に再評価される
    const stricter = reclassifyQuotaSummary(initial, 40);
    expect(stricter.overallHealth).toBe('warning');
    expect(stricter.models[0]?.health).toBe('warning');

    // しきい値を 10% に引き下げると healthy に戻る
    const relaxed = reclassifyQuotaSummary(stricter, 10);
    expect(relaxed.overallHealth).toBe('healthy');
    expect(relaxed.models[0]?.health).toBe('healthy');
  });
});
