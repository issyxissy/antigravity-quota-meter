export type QuotaHealth = 'healthy' | 'warning' | 'exhausted';

export interface ModelQuotaItem {
  label: string;
  modelId: string;
  tagTitle?: string;
  isRecommended: boolean;
  /** 0.0 〜 1.0 */
  remainingFraction: number;
  /** 0 〜 100 (整数) */
  remainingPercent: number;
  /** ISO 8601 timestamp (optional) */
  resetTime?: string;
  health: QuotaHealth;
}

export interface QuotaSummary {
  models: ModelQuotaItem[];
  lowestPercent: number | null;
  overallHealth: QuotaHealth;
  fetchedAtMs: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function classifyHealth(
  remainingPercent: number,
  warningThresholdPercent = 20,
): QuotaHealth {
  if (remainingPercent <= 0) {
    return 'exhausted';
  }
  if (remainingPercent < warningThresholdPercent) {
    return 'warning';
  }
  return 'healthy';
}

function clampFraction(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return null;
  }
  return Math.max(0, Math.min(1, raw));
}

function fractionToPercent(fraction: number): number {
  if (fraction <= 0) {
    return 0;
  }
  if (fraction >= 1) {
    return 100;
  }
  const rounded = Math.round(fraction * 100);
  // 0 < fraction なのに四捨五入で 0%（枯渇）と誤表示しないよう最低 1% とする
  if (rounded === 0 && fraction > 0) {
    return 1;
  }
  return rounded;
}

function extractSortOrder(cascadeData: Record<string, unknown>): Map<string, number> {
  const orderMap = new Map<string, number>();
  const sorts = cascadeData['clientModelSorts'];
  if (!Array.isArray(sorts)) {
    return orderMap;
  }

  let index = 0;
  for (const sortEntry of sorts) {
    if (!isRecord(sortEntry)) {
      continue;
    }
    const groups = sortEntry['groups'];
    if (!Array.isArray(groups)) {
      continue;
    }
    for (const group of groups) {
      if (!isRecord(group)) {
        continue;
      }
      const labels = group['modelLabels'];
      if (!Array.isArray(labels)) {
        continue;
      }
      for (const lbl of labels) {
        if (typeof lbl === 'string' && !orderMap.has(lbl)) {
          orderMap.set(lbl, index);
          index += 1;
        }
      }
    }
  }
  return orderMap;
}

/**
 * Language Server の GetUserStatus JSON ペイロードから安全にクォータ一覧を抽出する。
 */
export function parseGetUserStatusResponse(
  payload: unknown,
  options: { warningThresholdPercent?: number; nowMs?: number } = {},
): QuotaSummary {
  const warningThreshold = options.warningThresholdPercent ?? 20;
  const fetchedAtMs = options.nowMs ?? Date.now();

  if (!isRecord(payload)) {
    return {
      models: [],
      lowestPercent: null,
      overallHealth: 'healthy',
      fetchedAtMs,
    };
  }

  const userStatus = isRecord(payload['userStatus']) ? payload['userStatus'] : payload;
  const cascadeData = isRecord(userStatus['cascadeModelConfigData'])
    ? userStatus['cascadeModelConfigData']
    : undefined;

  if (!cascadeData) {
    return {
      models: [],
      lowestPercent: null,
      overallHealth: 'healthy',
      fetchedAtMs,
    };
  }

  const rawConfigs = cascadeData['clientModelConfigs'];
  if (!Array.isArray(rawConfigs)) {
    return {
      models: [],
      lowestPercent: null,
      overallHealth: 'healthy',
      fetchedAtMs,
    };
  }

  const sortOrder = extractSortOrder(cascadeData);
  const models: ModelQuotaItem[] = [];

  for (const item of rawConfigs) {
    if (!isRecord(item)) {
      continue;
    }

    const label = typeof item['label'] === 'string' && item['label'].trim() !== ''
      ? item['label'].trim()
      : undefined;
    const modelOrAlias = isRecord(item['modelOrAlias']) ? item['modelOrAlias'] : undefined;
    const fallbackModelId =
      typeof item['modelId'] === 'string' && item['modelId'].trim() !== ''
        ? item['modelId'].trim()
        : typeof modelOrAlias?.['model'] === 'string' && modelOrAlias['model'].trim() !== ''
          ? modelOrAlias['model'].trim()
          : undefined;

    const displayLabel = label ?? fallbackModelId;
    if (!displayLabel) {
      continue;
    }

    const quotaInfo = isRecord(item['quotaInfo']) ? item['quotaInfo'] : undefined;
    if (!quotaInfo) {
      continue;
    }

    // remainingFraction が省略されている場合（上限到達で 0 が default 省略された protobuf JSON ケース含む）にも対応
    const rawFraction = quotaInfo['remainingFraction'];
    const parsedFraction =
      rawFraction === undefined && typeof quotaInfo['resetTime'] === 'string'
        ? 0
        : clampFraction(rawFraction);

    if (parsedFraction === null) {
      continue;
    }

    const remainingPercent = fractionToPercent(parsedFraction);
    const resetTime =
      typeof quotaInfo['resetTime'] === 'string' && quotaInfo['resetTime'].trim() !== ''
        ? quotaInfo['resetTime'].trim()
        : undefined;
    const tagTitle =
      typeof item['tagTitle'] === 'string' && item['tagTitle'].trim() !== ''
        ? item['tagTitle'].trim()
        : undefined;
    const isRecommended = item['isRecommended'] === true;

    models.push({
      label: displayLabel,
      modelId: fallbackModelId ?? displayLabel,
      tagTitle,
      isRecommended,
      remainingFraction: parsedFraction,
      remainingPercent,
      resetTime,
      health: classifyHealth(remainingPercent, warningThreshold),
    });
  }

  if (sortOrder.size > 0) {
    models.sort((a, b) => {
      const orderA = sortOrder.get(a.label) ?? Number.MAX_SAFE_INTEGER;
      const orderB = sortOrder.get(b.label) ?? Number.MAX_SAFE_INTEGER;
      if (orderA !== orderB) {
        return orderA - orderB;
      }
      return 0;
    });
  }

  if (models.length === 0) {
    return {
      models: [],
      lowestPercent: null,
      overallHealth: 'healthy',
      fetchedAtMs,
    };
  }

  let lowestPercent = 100;
  for (const m of models) {
    if (m.remainingPercent < lowestPercent) {
      lowestPercent = m.remainingPercent;
    }
  }

  return {
    models,
    lowestPercent,
    overallHealth: classifyHealth(lowestPercent, warningThreshold),
    fetchedAtMs,
  };
}

/**
 * 設定変更（warningThresholdPercent 変更）時に、再通信せず既存の QuotaSummary のヘルス状態を即座に再評価する。
 */
export function reclassifyQuotaSummary(
  summary: QuotaSummary,
  warningThresholdPercent: number,
): QuotaSummary {
  if (summary.models.length === 0 || summary.lowestPercent === null) {
    return {
      ...summary,
      overallHealth: 'healthy',
    };
  }

  const updatedModels = summary.models.map((m) => ({
    ...m,
    health: classifyHealth(m.remainingPercent, warningThresholdPercent),
  }));

  return {
    ...summary,
    models: updatedModels,
    overallHealth: classifyHealth(summary.lowestPercent, warningThresholdPercent),
  };
}
