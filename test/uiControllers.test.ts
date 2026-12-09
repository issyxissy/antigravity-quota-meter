import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuotaSummary } from '../src/domain/quotaParser.js';
import type { QuotaService } from '../src/domain/quotaService.js';

interface FakeQuickPickInstance {
  title?: string;
  placeholder?: string;
  matchOnDescription: boolean;
  busy: boolean;
  buttons: unknown[];
  items: Array<{ label: string; description?: string; alwaysShow?: boolean; action?: string }>;
  selectedItems: Array<{ label: string; description?: string; action?: string }>;
  shown: boolean;
  disposed: boolean;
  triggerButton: (btn: unknown) => Promise<void>;
  triggerAccept: () => Promise<void>;
  triggerHide: () => void;
  show: () => void;
  hide: () => void;
  dispose: () => void;
}

const mockState = vi.hoisted(() => {
  const statusBarItems: Array<{
    alignment: number;
    priority?: number;
    name?: string;
    command?: string;
    text: string;
    tooltip?: string;
    color?: unknown;
    backgroundColor?: unknown;
    shown: boolean;
    disposed: boolean;
  }> = [];

  const quickPicks: FakeQuickPickInstance[] = [];

  return {
    statusBarItems,
    quickPicks,
    reset(): void {
      statusBarItems.length = 0;
      quickPicks.length = 0;
    },
  };
});

vi.mock('vscode', () => {
  class ThemeColor {
    public readonly id: string;
    public constructor(id: string) {
      this.id = id;
    }
  }

  class ThemeIcon {
    public readonly id: string;
    public constructor(id: string) {
      this.id = id;
    }
  }

  class Disposable {
    private readonly fn: () => void;
    public constructor(fn: () => void) {
      this.fn = fn;
    }
    public dispose(): void {
      this.fn();
    }
  }

  return {
    StatusBarAlignment: { Left: 1, Right: 2 },
    ThemeColor,
    ThemeIcon,
    Disposable,
    window: {
      createStatusBarItem(alignment: number, priority?: number) {
        const item = {
          alignment,
          priority,
          name: undefined as string | undefined,
          command: undefined as string | undefined,
          text: '',
          tooltip: undefined as string | undefined,
          color: undefined as unknown,
          backgroundColor: undefined as unknown,
          shown: false,
          disposed: false,
          show() {
            item.shown = true;
          },
          hide() {
            item.shown = false;
          },
          dispose() {
            item.disposed = true;
          },
        };
        mockState.statusBarItems.push(item);
        return item;
      },
      createQuickPick() {
        const buttonHandlers: Array<(btn: unknown) => unknown> = [];
        const acceptHandlers: Array<() => unknown> = [];
        const hideHandlers: Array<() => void> = [];

        const qp = {
          title: undefined as string | undefined,
          placeholder: undefined as string | undefined,
          matchOnDescription: false,
          busy: false,
          buttons: [] as unknown[],
          items: [] as Array<{ label: string; description?: string; alwaysShow?: boolean; action?: string }>,
          selectedItems: [] as Array<{ label: string; description?: string; action?: string }>,
          shown: false,
          disposed: false,
          onDidTriggerButton(cb: (btn: unknown) => unknown) {
            buttonHandlers.push(cb);
            return new Disposable(() => {
              const idx = buttonHandlers.indexOf(cb);
              if (idx >= 0) buttonHandlers.splice(idx, 1);
            });
          },
          onDidAccept(cb: () => unknown) {
            acceptHandlers.push(cb);
            return new Disposable(() => {
              const idx = acceptHandlers.indexOf(cb);
              if (idx >= 0) acceptHandlers.splice(idx, 1);
            });
          },
          onDidHide(cb: () => void) {
            hideHandlers.push(cb);
            return new Disposable(() => {
              const idx = hideHandlers.indexOf(cb);
              if (idx >= 0) hideHandlers.splice(idx, 1);
            });
          },
          async triggerButton(btn: unknown) {
            for (const h of [...buttonHandlers]) {
              await h(btn);
            }
          },
          async triggerAccept() {
            for (const h of [...acceptHandlers]) {
              await h();
            }
          },
          triggerHide() {
            for (const h of [...hideHandlers]) {
              h();
            }
          },
          show() {
            qp.shown = true;
          },
          hide() {
            qp.shown = false;
            qp.triggerHide();
          },
          dispose() {
            qp.disposed = true;
          },
        };
        mockState.quickPicks.push(qp);
        return qp;
      },
    },
  };
});

import { StatusBarController } from '../src/ui/statusBar.js';
import { QuotaQuickPickController } from '../src/ui/quickPick.js';

describe('StatusBarController', () => {
  beforeEach(() => {
    mockState.reset();
  });

  it('常にテキストを含まないアイコン単体のみを表示し、healthy / warning / exhausted と colorize=false を正しく切り替える', () => {
    const controller = new StatusBarController('antigravityQuota.showQuickPick');
    const sb = mockState.statusBarItems[0]!;
    expect(sb.shown).toBe(true);
    expect(sb.text).toBe('$(pulse)');

    const warningSummary: QuotaSummary = {
      models: [
        {
          label: 'Gemini Pro',
          modelId: 'gemini-pro',
          isRecommended: true,
          remainingFraction: 0.1,
          remainingPercent: 10,
          health: 'warning',
        },
      ],
      lowestPercent: 10,
      overallHealth: 'warning',
      fetchedAtMs: Date.now(),
    };

    controller.renderSummary(warningSummary, true, 'icon');
    expect(sb.text).toBe('$(warning)');
    expect(sb.color).toEqual({ id: 'statusBarItem.warningForeground' });

    // colorize = false の場合は警告状態でも通常アイコン・色なしになる
    controller.renderSummary(warningSummary, false, 'icon');
    expect(sb.text).toBe('$(pulse)');
    expect(sb.color).toBeUndefined();

    const exhaustedSummary: QuotaSummary = {
      ...warningSummary,
      lowestPercent: 0,
      overallHealth: 'exhausted',
    };
    controller.renderSummary(exhaustedSummary, true, 'icon');
    expect(sb.text).toBe('$(error)');
    expect(sb.color).toEqual({ id: 'statusBarItem.errorForeground' });

    // models モードではグループごとに独立した StatusBarItem を並べて色ではなくアイコンで表現する
    const multiSummary: QuotaSummary = {
      models: [
        {
          label: 'Gemini 4 Neon (High)',
          modelId: 'gemini-4-neon-high',
          isRecommended: true,
          remainingFraction: 0.4,
          remainingPercent: 40,
          health: 'healthy',
        },
        {
          label: 'Claude Opus 5.5 (High)',
          modelId: 'claude-opus-5-5-high',
          isRecommended: true,
          remainingFraction: 0,
          remainingPercent: 0,
          health: 'exhausted',
        },
      ],
      lowestPercent: 0,
      overallHealth: 'exhausted',
      fetchedAtMs: Date.now(),
    };
    controller.renderSummary(multiSummary, true, 'models');
    expect(sb.shown).toBe(false);
    expect(mockState.statusBarItems).toHaveLength(3);
    expect(mockState.statusBarItems[1]?.text).toBe('$(pass) G:40%');
    expect(mockState.statusBarItems[1]?.color).toBeUndefined();
    expect(mockState.statusBarItems[2]?.text).toBe('$(error) C:0%');
    expect(mockState.statusBarItems[2]?.color).toBeUndefined();

    controller.dispose();
    expect(sb.disposed).toBe(true);
  });
});

describe('QuotaQuickPickController', () => {
  beforeEach(() => {
    mockState.reset();
  });

  it('Loading → Error → Retry クリックで再取得 → Success への状態遷移、および右上ボタンでのまとめ/個別切替を正しく描画する', async () => {
    let mode: 'error' | 'empty' | 'success' = 'error';
    let clearCacheCount = 0;
    const updatedSummaries: QuotaSummary[] = [];
    let failCount = 0;
    let lastSummary: QuotaSummary | null = null;

    const fakeService = {
      getLastSummary: () => lastSummary,
      clearEndpointCache: () => {
        clearCacheCount += 1;
      },
      fetchQuotaSummary: async (): Promise<QuotaSummary> => {
        if (mode === 'error') {
          throw new Error('LS unreachable');
        }
        if (mode === 'empty') {
          lastSummary = {
            models: [],
            lowestPercent: null,
            overallHealth: 'healthy',
            fetchedAtMs: Date.now(),
          };
          return lastSummary;
        }
        const sharedReset = new Date(Date.now() + 90 * 60_000).toISOString();
        lastSummary = {
          models: [
            {
              label: 'Gemini 4 Neon (High)',
              modelId: 'gemini-4-neon-high',
              isRecommended: true,
              remainingFraction: 0.6,
              remainingPercent: 60,
              resetTime: sharedReset,
              health: 'healthy',
            },
            {
              label: 'Gemini 4 Carbon (Low)',
              modelId: 'gemini-4-carbon-low',
              isRecommended: true,
              remainingFraction: 0.6,
              remainingPercent: 60,
              resetTime: sharedReset,
              health: 'healthy',
            },
          ],
          lowestPercent: 60,
          overallHealth: 'healthy',
          fetchedAtMs: Date.now(),
        };
        return lastSummary;
      },
    } as unknown as QuotaService;

    const controller = new QuotaQuickPickController(
      fakeService,
      (s) => updatedSummaries.push(s),
      () => {
        failCount += 1;
      },
    );

    // 1. 初回オープン（Error 状態）
    await controller.show(() => 20);
    const qp = mockState.quickPicks[0]!;
    expect(qp.busy).toBe(false);
    expect(failCount).toBe(1);
    expect(qp.items[0]?.action).toBe('retry');
    expect(qp.items[0]?.label).toContain('取得できませんでした');

    // 2. エラー行を選択して Enter（Retry）→ Empty 状態へ遷移
    mode = 'empty';
    qp.selectedItems = [qp.items[0]!];
    await qp.triggerAccept();
    expect(clearCacheCount).toBe(1);
    expect(qp.items[0]?.label).toContain('表示可能なモデルクォータ情報がありません');

    // 3. 右上リフレッシュボタン（buttons[1]）押下 → Success（共有プールまとめ表示 1行）へ遷移
    mode = 'success';
    await qp.triggerButton(qp.buttons[1]);
    expect(clearCacheCount).toBe(2);
    expect(updatedSummaries).toHaveLength(2);
    expect(qp.items).toHaveLength(1);
    expect(qp.items[0]?.label).toBe('$(pass) Gemini 4');
    expect(qp.items[0]?.description).toContain('60%');
    expect(qp.items[0]?.alwaysShow).toBeUndefined();

    // 4. 右上切替ボタン（buttons[0]）押下 → 個別表示（2行）に即時切替
    await qp.triggerButton(qp.buttons[0]);
    expect(qp.items).toHaveLength(2);
    expect(qp.items[0]?.label).toBe('$(pass) Gemini 4 Neon (High)');

    // 5. 明示的 dispose で QuickPick とリスナーが解放される
    controller.dispose();
    expect(qp.disposed).toBe(true);
  });
});
