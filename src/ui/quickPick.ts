import * as vscode from 'vscode';
import type { QuotaSummary } from '../domain/quotaParser.js';
import type { QuotaService } from '../domain/quotaService.js';
import { formatModelRows, type QuotaViewMode } from '../domain/quickPickFormatter.js';

interface QuotaPickItem extends vscode.QuickPickItem {
  action?: 'retry';
}

/**
 * クリック時にモデル残量一覧と復活までの時間（あと Xh Ym）を表示する QuickPick コントローラ。
 * 右上ボタンで「共有プールまとめ表示 (grouped)」と「全モデル個別表示 (individual)」をワンクリック切替できる。
 */
export class QuotaQuickPickController implements vscode.Disposable {
  private readonly quotaService: QuotaService;
  private readonly onSummaryUpdated: (summary: QuotaSummary) => void;
  private readonly onFetchFailed: () => void;
  private activeQuickPick: vscode.QuickPick<QuotaPickItem> | null = null;
  private activeListeners: vscode.Disposable[] = [];
  private currentMode: QuotaViewMode = 'grouped';
  private modeInitialized = false;

  public constructor(
    quotaService: QuotaService,
    onSummaryUpdated: (summary: QuotaSummary) => void,
    onFetchFailed: () => void,
  ) {
    this.quotaService = quotaService;
    this.onSummaryUpdated = onSummaryUpdated;
    this.onFetchFailed = onFetchFailed;
  }

  public async show(
    getWarningThreshold: () => number,
    defaultViewMode: QuotaViewMode = 'grouped',
  ): Promise<void> {
    if (!this.modeInitialized) {
      this.currentMode = defaultViewMode;
      this.modeInitialized = true;
    }

    if (this.activeQuickPick) {
      this.activeQuickPick.show();
      await this.refreshIntoQuickPick(this.activeQuickPick, getWarningThreshold(), true);
      return;
    }

    const qp = vscode.window.createQuickPick<QuotaPickItem>();
    this.activeQuickPick = qp;

    const createToggleButton = (): vscode.QuickInputButton =>
      this.currentMode === 'grouped'
        ? {
            iconPath: new vscode.ThemeIcon('list-tree'),
            tooltip: '全モデル個別表示に切り替える',
          }
        : {
            iconPath: new vscode.ThemeIcon('combine'),
            tooltip: '共有プールまとめ表示に切り替える',
          };

    const refreshButton: vscode.QuickInputButton = {
      iconPath: new vscode.ThemeIcon('refresh'),
      tooltip: '残量情報を再取得',
    };

    let toggleButton = createToggleButton();

    const updateHeaderAndButtons = (): void => {
      toggleButton = createToggleButton();
      qp.title =
        this.currentMode === 'grouped'
          ? 'Antigravity モデル残量・復活時間（共有プールまとめ）'
          : 'Antigravity モデル残量・復活時間（全モデル一覧）';
      qp.buttons = [toggleButton, refreshButton];
    };

    qp.placeholder = 'モデル名で絞り込み...';
    qp.matchOnDescription = true;
    qp.matchOnDetail = true;
    updateHeaderAndButtons();

    // 直近キャッシュがあれば即座に初期描画しつつ、バックグラウンドで最新状態を取りに行く
    const cached = this.quotaService.getLastSummary();
    if (cached && cached.models.length > 0) {
      qp.items = formatModelRows(cached.models, Date.now(), this.currentMode);
    } else {
      qp.items = [
        {
          label: '$(sync~spin) クォータ情報を取得中...',
          description: 'ローカル Language Server に問い合わせています',
          alwaysShow: true,
        },
      ];
    }

    this.disposeListeners();
    this.activeListeners = [
      qp.onDidTriggerButton(async (btn) => {
        if (btn === refreshButton) {
          this.quotaService.clearEndpointCache();
          await this.refreshIntoQuickPick(qp, getWarningThreshold(), true);
          return;
        }
        if (btn === toggleButton) {
          this.currentMode =
            this.currentMode === 'grouped' ? 'individual' : 'grouped';
          updateHeaderAndButtons();
          const latest = this.quotaService.getLastSummary();
          if (latest && latest.models.length > 0) {
            qp.items = formatModelRows(latest.models, Date.now(), this.currentMode);
          }
        }
      }),
      qp.onDidAccept(async () => {
        const selected = qp.selectedItems[0];
        if (selected?.action === 'retry') {
          this.quotaService.clearEndpointCache();
          await this.refreshIntoQuickPick(qp, getWarningThreshold(), true);
          return;
        }
        qp.hide();
      }),
      qp.onDidHide(() => {
        this.disposeListeners();
        if (this.activeQuickPick === qp) {
          this.activeQuickPick = null;
        }
        qp.dispose();
      }),
    ];

    qp.show();
    await this.refreshIntoQuickPick(qp, getWarningThreshold(), false);
  }

  private async refreshIntoQuickPick(
    qp: vscode.QuickPick<QuotaPickItem>,
    warningThresholdPercent: number,
    showLoadingPlaceholder: boolean,
  ): Promise<void> {
    qp.busy = true;
    if (showLoadingPlaceholder) {
      qp.items = [
        {
          label: '$(sync~spin) クォータ情報を更新中...',
          description: 'ローカル Language Server に問い合わせています',
          alwaysShow: true,
        },
      ];
    }

    try {
      const summary = await this.quotaService.fetchQuotaSummary({
        warningThresholdPercent,
      });
      if (this.activeQuickPick !== qp) {
        return;
      }

      this.onSummaryUpdated(summary);

      if (summary.models.length === 0) {
        qp.items = [
          {
            label: '$(info) 表示可能なモデルクォータ情報がありません',
            description: 'Antigravity IDE へのログイン状態を確認してください（クリックで再試行）',
            alwaysShow: true,
            action: 'retry',
          },
        ];
      } else {
        qp.items = formatModelRows(summary.models, Date.now(), this.currentMode);
      }
    } catch (err) {
      if (this.activeQuickPick !== qp) {
        return;
      }
      this.onFetchFailed();
      const reason = err instanceof Error ? err.message : '不明なエラーが発生しました';
      qp.items = [
        {
          label: '$(error) クォータ情報を取得できませんでした（クリックして再試行）',
          description: reason,
          alwaysShow: true,
          action: 'retry',
        },
      ];
    } finally {
      if (this.activeQuickPick === qp) {
        qp.busy = false;
      }
    }
  }

  private disposeListeners(): void {
    for (const d of this.activeListeners) {
      d.dispose();
    }
    this.activeListeners = [];
  }

  public dispose(): void {
    this.disposeListeners();
    if (this.activeQuickPick) {
      const qp = this.activeQuickPick;
      this.activeQuickPick = null;
      qp.dispose();
    }
  }
}
