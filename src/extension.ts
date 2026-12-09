import * as vscode from 'vscode';
import { LsDiscovery, parseEnvEndpoint, type LsEndpointTarget } from './discovery/lsDiscovery.js';
import { QuotaService } from './domain/quotaService.js';
import type { QuotaViewMode } from './domain/quickPickFormatter.js';
import { reclassifyQuotaSummary, type QuotaSummary } from './domain/quotaParser.js';
import { QuotaQuickPickController } from './ui/quickPick.js';
import { StatusBarController, type StatusBarStyle } from './ui/statusBar.js';

const CMD_SHOW_QUICK_PICK = 'antigravityQuota.showQuickPick';
const CMD_REFRESH = 'antigravityQuota.refresh';
const CONFIG_SECTION = 'antigravityQuota';
const BUILTIN_ANTIGRAVITY_EXT_ID = 'google.google-antigravity';

interface BuiltinAntigravityExports {
  readonly csrfToken?: unknown;
  readonly port?: unknown;
  readonly client?: {
    readonly csrfToken?: unknown;
    readonly port?: unknown;
    readonly serverUrl?: unknown;
  };
}

/**
 * Antigravity IDE 組み込みの `google.google-antigravity` 拡張から、
 * このウィンドウが接続している `agy --hub` サーバ（Gemini 4 + Claude 全モデル保持）のポートと CSRF トークンを取得する。
 */
async function resolveHostExtensionEndpoints(): Promise<LsEndpointTarget[]> {
  const ext = vscode.extensions.getExtension<BuiltinAntigravityExports>(
    BUILTIN_ANTIGRAVITY_EXT_ID,
  );
  if (!ext) {
    return [];
  }

  const exportsObj = ext.isActive ? ext.exports : await ext.activate();
  if (!exportsObj || typeof exportsObj !== 'object') {
    return [];
  }

  const csrfToken =
    typeof exportsObj.csrfToken === 'string' && exportsObj.csrfToken.trim() !== ''
      ? exportsObj.csrfToken.trim()
      : typeof exportsObj.client?.csrfToken === 'string' &&
          exportsObj.client.csrfToken.trim() !== ''
        ? exportsObj.client.csrfToken.trim()
        : undefined;

  if (!csrfToken) {
    return [];
  }

  const results: LsEndpointTarget[] = [];

  // serverUrl が明示されている場合（127.0.0.1 / localhost 限定で受け入れる）
  if (typeof exportsObj.client?.serverUrl === 'string') {
    const parsed = parseEnvEndpoint({
      ANTIGRAVITY_LS_ADDRESS: exportsObj.client.serverUrl,
      ANTIGRAVITY_CSRF_TOKEN: csrfToken,
    });
    if (parsed) {
      results.push(parsed);
    }
  }

  const rawPort =
    typeof exportsObj.port === 'number'
      ? exportsObj.port
      : typeof exportsObj.client?.port === 'number'
        ? exportsObj.client.port
        : undefined;

  if (
    typeof rawPort === 'number' &&
    Number.isInteger(rawPort) &&
    rawPort > 0 &&
    rawPort <= 65535
  ) {
    results.push({ protocol: 'http', port: rawPort, csrfToken });
    results.push({ protocol: 'https', port: rawPort, csrfToken });
  }

  return results;
}

interface ExtensionConfig {
  autoRefreshIntervalSeconds: number;
  warningThresholdPercent: number;
  colorizeStatusBarIcon: boolean;
  defaultViewMode: QuotaViewMode;
  statusBarStyle: StatusBarStyle;
}

function readConfig(): ExtensionConfig {
  const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
  const rawInterval = cfg.get<number>('autoRefreshIntervalSeconds', 120);
  const rawThreshold = cfg.get<number>('warningThresholdPercent', 20);
  const colorize = cfg.get<boolean>('colorizeStatusBarIcon', true);
  const rawMode = cfg.get<string>('defaultViewMode', 'grouped');
  const rawStyle = cfg.get<string>('statusBarStyle', 'models');

  const autoRefreshIntervalSeconds = Number.isFinite(rawInterval)
    ? Math.max(0, Math.min(3600, Math.floor(rawInterval)))
    : 120;
  const warningThresholdPercent = Number.isFinite(rawThreshold)
    ? Math.max(1, Math.min(99, Math.floor(rawThreshold)))
    : 20;
  const defaultViewMode: QuotaViewMode =
    rawMode === 'individual' ? 'individual' : 'grouped';
  const statusBarStyle: StatusBarStyle =
    rawStyle === 'icon' ? 'icon' : 'models';

  return {
    autoRefreshIntervalSeconds,
    warningThresholdPercent,
    colorizeStatusBarIcon: colorize,
    defaultViewMode,
    statusBarStyle,
  };
}

export function activate(context: vscode.ExtensionContext): void {
  const discovery = new LsDiscovery(
    undefined,
    undefined,
    undefined,
    resolveHostExtensionEndpoints,
  );
  const quotaService = new QuotaService(discovery);
  const statusBar = new StatusBarController(CMD_SHOW_QUICK_PICK);

  const applySummaryToStatusBar = (summary: QuotaSummary): void => {
    const { colorizeStatusBarIcon, warningThresholdPercent, statusBarStyle } = readConfig();
    const reclassified = reclassifyQuotaSummary(summary, warningThresholdPercent);
    statusBar.renderSummary(reclassified, colorizeStatusBarIcon, statusBarStyle);
  };

  const quickPick = new QuotaQuickPickController(
    quotaService,
    applySummaryToStatusBar,
    () => statusBar.renderError(),
  );

  const silentBackgroundRefresh = async (): Promise<void> => {
    const { warningThresholdPercent } = readConfig();
    try {
      const summary = await quotaService.fetchQuotaSummary({
        warningThresholdPercent,
      });
      applySummaryToStatusBar(summary);
    } catch {
      // バックグラウンド更新の失敗時はポップアップ通知で邪魔をせずステータスバーを控えめな状態に保つ
      statusBar.renderError();
    }
  };

  let timer: NodeJS.Timeout | undefined;
  const setupAutoRefreshTimer = (): void => {
    if (timer) {
      clearInterval(timer);
      timer = undefined;
    }
    const { autoRefreshIntervalSeconds } = readConfig();
    if (autoRefreshIntervalSeconds > 0) {
      const intervalMs = Math.max(15, autoRefreshIntervalSeconds) * 1000;
      timer = setInterval(() => {
        void silentBackgroundRefresh();
      }, intervalMs);
    }
  };

  context.subscriptions.push(
    statusBar,
    quickPick,
    vscode.commands.registerCommand(CMD_SHOW_QUICK_PICK, async () => {
      const cfg = readConfig();
      await quickPick.show(() => readConfig().warningThresholdPercent, cfg.defaultViewMode);
    }),
    vscode.commands.registerCommand(CMD_REFRESH, async () => {
      quotaService.clearEndpointCache();
      await silentBackgroundRefresh();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(CONFIG_SECTION)) {
        setupAutoRefreshTimer();
        const last = quotaService.getLastSummary();
        if (last) {
          applySummaryToStatusBar(last);
        }
      }
    }),
    new vscode.Disposable(() => {
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
    }),
  );

  setupAutoRefreshTimer();
  // 起動直後に一度だけバックグラウンドで状態を取得しておくことで初回クリックの体感速度を高める
  void silentBackgroundRefresh();
}

export function deactivate(): void {
  // Subscriptions are automatically disposed by VS Code Extension Host
}
