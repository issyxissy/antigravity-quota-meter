import type { ModelQuotaItem, QuotaHealth } from './quotaParser.js';
import { formatProgressBar, formatResetCountdown } from './timeFormatter.js';

export type QuotaViewMode = 'grouped' | 'individual';

export interface FormattedQuickPickRow {
  label: string;
  description: string;
  detail?: string;
}

export interface QuotaPoolGroup {
  poolTitle: string;
  familyBreakdown: string;
  modelCount: number;
  remainingFraction: number;
  remainingPercent: number;
  resetTime?: string;
  health: QuotaHealth;
}

const TIER_SUFFIX_REGEX = /\s*\((?:Low|Medium|High|XHigh|Thinking|Fast|Preview|Experimental)\)\s*$/i;

function healthIcon(health: QuotaHealth): string {
  switch (health) {
    case 'exhausted':
      return '$(error)';
    case 'warning':
      return '$(warning)';
    case 'healthy':
      return '$(pass)';
  }
}

/**
 * モデル名から `(Low)` / `(High)` 等の思考ティア接尾辞や `Orchestrator (Neon)` のバリアントを取り除きファミリー名を抽出する。
 */
export function extractModelFamily(label: string): string {
  const trimmed = label.trim();
  if (/^Orchestrator\s*\([^)]+\)$/i.test(trimmed)) {
    return 'Orchestrator';
  }
  const stripped = trimmed.replace(TIER_SUFFIX_REGEX, '').trim();
  return stripped !== '' ? stripped : trimmed;
}

function uniquePreservingOrder(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

/**
 * ファミリー名一覧から、プール見出し（例: `Gemini 4 / Orchestrator`, `Claude 5.5`）と
 * 簡潔な内訳テキスト（例: `Gemini 4 (Neon, Carbon, Hydrogen), Orchestrator`）を生成する。
 */
export function summarizePoolFamilies(families: readonly string[]): {
  poolTitle: string;
  familyBreakdown: string;
} {
  const uniqueFamilies = uniquePreservingOrder(families);
  if (uniqueFamilies.length === 0) {
    return { poolTitle: 'Unknown Pool', familyBreakdown: '' };
  }
  if (uniqueFamilies.length === 1) {
    const single = uniqueFamilies[0]!;
    return { poolTitle: single, familyBreakdown: single };
  }

  // 1. 内訳文字列の圧縮（例: "Gemini 4 Neon", "Gemini 4 Carbon" → "Gemini 4 (Neon, Carbon)"）
  //    "Claude Opus 5.5", "Claude Sonnet 5.5" → "Claude Opus 5.5, Claude Sonnet 5.5"
  const geminiPrefixMatch = uniqueFamilies.filter((f) => /^Gemini\s+\d+\s+\S+/i.test(f));
  let breakdownParts: string[];
  let titleParts: string[];

  if (geminiPrefixMatch.length >= 2) {
    // 共通の "Gemini <ver>" プレフィックスごとに束ねる
    const groupedByMajor = new Map<string, string[]>();
    const others: string[] = [];

    for (const fam of uniqueFamilies) {
      const m = fam.match(/^(Gemini\s+\d+)\s+(.+)$/i);
      if (m?.[1] && m[2]) {
        const major = m[1];
        const variant = m[2];
        const list = groupedByMajor.get(major) ?? [];
        list.push(variant);
        groupedByMajor.set(major, list);
      } else {
        others.push(fam);
      }
    }

    titleParts = [...groupedByMajor.keys(), ...others];
    breakdownParts = [
      ...[...groupedByMajor.entries()].map(([major, variants]) =>
        variants.length >= 2 ? `${major} (${variants.join(', ')})` : `${major} ${variants[0] ?? ''}`,
      ),
      ...others,
    ];
  } else {
    // Claude Opus 5.5 / Claude Sonnet 5.5 等の共通ベンダー＋バージョン検出
    const claudeVerMatches = uniqueFamilies.map((f) => f.match(/^Claude\s+(\S+)\s+([\d.]+)$/i));
    const allClaudeSameVer =
      claudeVerMatches.length >= 2 &&
      claudeVerMatches.every((m) => m !== null && m[2] === claudeVerMatches[0]?.[2]);

    if (allClaudeSameVer) {
      const ver = claudeVerMatches[0]![2]!;
      const editions = claudeVerMatches.map((m) => m![1]!);
      titleParts = [`Claude ${ver}`];
      breakdownParts = [`Claude ${ver} (${editions.join(', ')})`];
    } else {
      titleParts = uniqueFamilies.length <= 2 ? uniqueFamilies : [uniqueFamilies[0]!, `ほか${uniqueFamilies.length - 1}系統`];
      breakdownParts = uniqueFamilies;
    }
  }

  return {
    poolTitle: titleParts.join(' / '),
    familyBreakdown: breakdownParts.join(', '),
  };
}

function getModelCategory(label: string): string {
  if (/\bgemini\b/i.test(label)) {
    return 'gemini';
  }
  if (/\borchestrator\b/i.test(label)) {
    return 'orchestrator';
  }
  if (/\bclaude\b/i.test(label)) {
    return 'claude';
  }
  return 'other';
}

function buildBucketKey(model: ModelQuotaItem): string {
  // 生の小数点第8位精度の remainingFraction と秒単位の resetTime が一致するモデルを同一共有バケットと判定する。
  // ただし Gemini / Orchestrator / Claude / その他のカテゴリ間は必ず別バケットとして分離する。
  // また「未使用 100% かつ resetTime が未設定」のモデル同士は別バケットである可能性があるためファミリー名を含めて分離する。
  const category = getModelCategory(model.label);
  const normalizedFraction = model.remainingFraction.toFixed(6);
  if (model.resetTime) {
    return `shared:${category}:${normalizedFraction}@${model.resetTime}`;
  }
  return `untracked:${category}:${extractModelFamily(model.label)}:${normalizedFraction}`;
}

/**
 * 同じクォータバケット（`remainingFraction` + `resetTime` が一致）を共有するモデル群を自動グループ化する。
 */
export function groupModelsBySharedPool(
  models: readonly ModelQuotaItem[],
): QuotaPoolGroup[] {
  const buckets = new Map<
    string,
    {
      representative: ModelQuotaItem;
      families: string[];
      count: number;
    }
  >();

  for (const model of models) {
    const key = buildBucketKey(model);
    const family = extractModelFamily(model.label);
    const existing = buckets.get(key);
    if (existing) {
      existing.families.push(family);
      existing.count += 1;
    } else {
      buckets.set(key, {
        representative: model,
        families: [family],
        count: 1,
      });
    }
  }

  const groups: QuotaPoolGroup[] = [];
  for (const bucket of buckets.values()) {
    const { poolTitle, familyBreakdown } = summarizePoolFamilies(bucket.families);
    const rep = bucket.representative;
    groups.push({
      poolTitle,
      familyBreakdown,
      modelCount: bucket.count,
      remainingFraction: rep.remainingFraction,
      remainingPercent: rep.remainingPercent,
      resetTime: rep.resetTime,
      health: rep.health,
    });
  }

  return groups;
}

export interface StatusBarPoolItem {
  text: string;
  tooltip: string;
  health: QuotaHealth;
}

function shortenPoolTitle(poolTitle: string): string {
  const trimmed = poolTitle.trim();
  if (/^Gemini\b/i.test(trimmed)) {
    return 'G';
  }
  if (/^Orchestrator\b/i.test(trimmed)) {
    return 'O';
  }
  if (/^Claude\b/i.test(trimmed)) {
    return 'C';
  }
  return trimmed.slice(0, 1).toUpperCase() || '?';
}

export function formatStatusBarPools(
  models: readonly ModelQuotaItem[],
): StatusBarPoolItem[] {
  const pools = groupModelsBySharedPool(models);
  return pools.map((pool) => {
    const icon = healthIcon(pool.health);
    const shortName = shortenPoolTitle(pool.poolTitle);
    const text = `${icon} ${shortName}:${pool.remainingPercent}%`;
    const tooltip =
      pool.modelCount > 1 || pool.familyBreakdown !== pool.poolTitle
        ? `${pool.poolTitle}: ${pool.remainingPercent}% (${pool.familyBreakdown})`
        : `${pool.poolTitle}: ${pool.remainingPercent}%`;
    return {
      text,
      tooltip,
      health: pool.health,
    };
  });
}

export function formatModelRows(
  models: readonly ModelQuotaItem[],
  nowMs: number,
  mode: QuotaViewMode = 'grouped',
): FormattedQuickPickRow[] {
  if (mode === 'individual') {
    return models.map((model) => {
      const icon = healthIcon(model.health);
      const bar = formatProgressBar(model.remainingPercent, 10);
      const pctText = `${String(model.remainingPercent).padStart(3, ' ')}%`;
      const countdown = formatResetCountdown(
        model.resetTime,
        nowMs,
        model.remainingPercent,
      );

      return {
        label: `${icon} ${model.label}`,
        description: `${bar} ${pctText}   •   ${countdown}`,
      };
    });
  }

  const pools = groupModelsBySharedPool(models);
  return pools.map((pool) => {
    const icon = healthIcon(pool.health);
    const bar = formatProgressBar(pool.remainingPercent, 10);
    const pctText = `${String(pool.remainingPercent).padStart(3, ' ')}%`;
    const countdown = formatResetCountdown(
      pool.resetTime,
      nowMs,
      pool.remainingPercent,
    );

    const showDetail =
      pool.modelCount > 1 || pool.familyBreakdown !== pool.poolTitle;

    return {
      label: `${icon} ${pool.poolTitle}`,
      description: `${bar} ${pctText}   •   ${countdown}`,
      ...(showDetail
        ? { detail: `   共有枠 (${pool.modelCount}モデル): ${pool.familyBreakdown}` }
        : {}),
    };
  });
}
