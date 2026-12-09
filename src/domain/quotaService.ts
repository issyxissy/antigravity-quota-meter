import { LoopbackRpcClient, type RpcTransport } from '../client/lsRpcClient.js';
import { LsDiscovery, type LsEndpointTarget } from '../discovery/lsDiscovery.js';
import { parseGetUserStatusResponse, type QuotaSummary } from './quotaParser.js';

export interface QuotaServiceOptions {
  warningThresholdPercent?: number;
}

/**
 * Language Server 接続先キャッシュ・並行リクエスト合流（Single-flight）・クォータ取得を担うサービス。
 */
export class QuotaService {
  private readonly discovery: LsDiscovery;
  private readonly rpcClient: RpcTransport;
  private cachedTarget: LsEndpointTarget | null = null;
  private lastSummary: QuotaSummary | null = null;
  private inFlightPromise: Promise<QuotaSummary> | null = null;

  public constructor(
    discovery: LsDiscovery = new LsDiscovery(),
    rpcClient: RpcTransport = new LoopbackRpcClient(),
  ) {
    this.discovery = discovery;
    this.rpcClient = rpcClient;
  }

  public getLastSummary(): QuotaSummary | null {
    return this.lastSummary;
  }

  public clearEndpointCache(): void {
    this.cachedTarget = null;
  }

  /**
   * 最新のクォータ情報を取得する。同時に複数回呼ばれた場合は実行中の Promise を共有する。
   */
  public async fetchQuotaSummary(options: QuotaServiceOptions = {}): Promise<QuotaSummary> {
    if (this.inFlightPromise) {
      return this.inFlightPromise;
    }

    const task = this.executeFetch(options).finally(() => {
      this.inFlightPromise = null;
    });
    this.inFlightPromise = task;
    return task;
  }

  private async executeFetch(options: QuotaServiceOptions): Promise<QuotaSummary> {
    const warningThreshold = options.warningThresholdPercent ?? 20;

    // 1. キャッシュ済みエンドポイントがあれば最初に試行
    if (this.cachedTarget) {
      try {
        const payload = await this.rpcClient.callGetUserStatus(this.cachedTarget);
        const summary = parseGetUserStatusResponse(payload, {
          warningThresholdPercent: warningThreshold,
        });
        this.lastSummary = summary;
        return summary;
      } catch {
        // LS 再起動等でポート/トークンが変わった可能性があるためキャッシュを破棄して再検出へ進む
        this.cachedTarget = null;
      }
    }

    // 2. プロセス・ポートを再検出して順番に試行
    const targets = await this.discovery.discoverTargets();
    if (targets.length === 0) {
      throw new Error('実行中の Antigravity Language Server が見つかりませんでした。');
    }

    let lastError: Error | null = null;
    for (const target of targets) {
      try {
        const payload = await this.rpcClient.callGetUserStatus(target);
        const summary = parseGetUserStatusResponse(payload, {
          warningThresholdPercent: warningThreshold,
        });
        this.cachedTarget = target;
        this.lastSummary = summary;
        return summary;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error('Unknown RPC error');
      }
    }

    throw new Error(
      lastError
        ? `Language Server からの残量取得に失敗しました (${lastError.message})`
        : 'Language Server からの残量取得に失敗しました。',
    );
  }
}
