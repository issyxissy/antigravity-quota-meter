import * as vscode from 'vscode';
import { formatStatusBarPools } from '../domain/quickPickFormatter.js';
import type { QuotaSummary } from '../domain/quotaParser.js';

export type StatusBarStyle = 'models' | 'icon';

/**
 * ステータスバー右側にモデルグループ別の短縮表示またはアイコンのみを表示するコントローラ。
 */
export class StatusBarController implements vscode.Disposable {
  private readonly commandId: string;
  private readonly item: vscode.StatusBarItem;
  private readonly modelItems: vscode.StatusBarItem[] = [];

  public constructor(commandId: string) {
    this.commandId = commandId;
    this.item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Right,
      100,
    );
    this.item.name = 'Antigravity Model Quota';
    this.item.command = commandId;
    this.renderIdle();
    this.item.show();
  }

  private hideModelItems(): void {
    for (const modelItem of this.modelItems) {
      modelItem.hide();
    }
  }

  private ensureModelItem(index: number): vscode.StatusBarItem {
    const existing = this.modelItems[index];
    if (existing) {
      return existing;
    }
    const created = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Right,
      99 - index * 0.001,
    );
    created.name = `Antigravity Model Quota (${index + 1})`;
    created.command = this.commandId;
    this.modelItems.push(created);
    return created;
  }

  public renderIdle(): void {
    this.hideModelItems();
    this.item.text = '$(pulse)';
    this.item.color = undefined;
    this.item.backgroundColor = undefined;
    this.item.tooltip = 'Antigravity モデル残量を確認（クリックして一覧を表示）';
    this.item.show();
  }

  public renderSummary(
    summary: QuotaSummary,
    colorize: boolean,
    style: StatusBarStyle = 'models',
  ): void {
    if (style === 'models' && summary.models.length > 0) {
      this.item.hide();
      const pools = formatStatusBarPools(summary.models);
      pools.forEach((pool, index) => {
        const modelItem = this.ensureModelItem(index);
        modelItem.text = pool.text;
        modelItem.tooltip = `${pool.tooltip}\n（クリックして一覧を表示）`;
        modelItem.color = undefined;
        modelItem.backgroundColor = undefined;
        modelItem.show();
      });
      for (let i = pools.length; i < this.modelItems.length; i++) {
        this.modelItems[i]?.hide();
      }
      return;
    }

    this.hideModelItems();
    this.item.show();

    if (!colorize || summary.models.length === 0) {
      this.item.text = '$(pulse)';
      this.item.color = undefined;
      this.item.backgroundColor = undefined;
      this.item.tooltip = 'Antigravity モデル残量を確認（クリックして一覧を表示）';
      return;
    }

    if (summary.overallHealth === 'exhausted') {
      this.item.text = '$(error)';
      this.item.color = new vscode.ThemeColor('statusBarItem.errorForeground');
      this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
      this.item.tooltip = 'Antigravity モデル残量: 枯渇しているモデルがあります（クリックして確認）';
      return;
    }

    if (summary.overallHealth === 'warning') {
      this.item.text = '$(warning)';
      this.item.color = new vscode.ThemeColor('statusBarItem.warningForeground');
      this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      this.item.tooltip = 'Antigravity モデル残量: 残量が少ないモデルがあります（クリックして確認）';
      return;
    }

    this.item.text = '$(pulse)';
    this.item.color = undefined;
    this.item.backgroundColor = undefined;
    this.item.tooltip = 'Antigravity モデル残量を確認（クリックして一覧を表示）';
  }

  public renderError(): void {
    this.hideModelItems();
    this.item.text = '$(pulse)';
    this.item.color = undefined;
    this.item.backgroundColor = undefined;
    this.item.tooltip = 'Antigravity モデル残量（クリックして再取得）';
    this.item.show();
  }

  public dispose(): void {
    this.item.dispose();
    for (const modelItem of this.modelItems) {
      modelItem.dispose();
    }
  }
}
