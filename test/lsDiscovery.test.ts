import { describe, expect, it } from 'vitest';
import {
  LsDiscovery,
  parseEnvEndpoint,
  parseListeningPortsFromLsof,
  parseListeningPortsFromSs,
  parsePsOutput,
  type CommandRunner,
} from '../src/discovery/lsDiscovery.js';
import { QuotaService } from '../src/domain/quotaService.js';
import type { RpcTransport } from '../src/client/lsRpcClient.js';

describe('lsDiscovery parsers', () => {
  it('ps出力からlanguage_serverバイナリのみを抽出し、nodeスクリプト等の誤マッチを除外する', () => {
    const samplePs = [
      ' 8869 /Applications/Antigravity.app/Contents/Resources/bin/language_server --standalone --override_ide_name antigravity --csrf_token secret-token-123 --app_data_dir antigravity',
      ' 42790 node -e const x = "language_server --csrf_token fake-token";',
      ' 1200 /usr/local/bin/language_server_macos_arm --csrf_token=other-token-456 --extension_server_port 51234',
    ].join('\n');

    const candidates = parsePsOutput(samplePs);
    expect(candidates).toHaveLength(2);
    // Antigravity フラグ付きプロセスが最優先になること
    expect(candidates[0]).toEqual({
      pid: 8869,
      csrfToken: 'secret-token-123',
      extensionServerPort: undefined,
      isAntigravity: true,
    });
    expect(candidates[1]).toEqual({
      pid: 1200,
      csrfToken: 'other-token-456',
      extensionServerPort: 51234,
      isAntigravity: false,
    });
  });

  it('空白を含むディレクトリ配下の language_server バイナリパスも正しく検出する', () => {
    const samplePs =
      ' 9912 /Users/test/My Apps/Antigravity.app/Contents/Resources/bin/language_server_macos --standalone --override_ide_name antigravity --csrf_token tok-space-99';
    const candidates = parsePsOutput(samplePs);
    expect(candidates).toEqual([
      {
        pid: 9912,
        csrfToken: 'tok-space-99',
        extensionServerPort: undefined,
        isAntigravity: true,
      },
    ]);
  });

  it('lsof出力からLISTENポート一覧を重複なく抽出する', () => {
    const lsofOut = [
      'COMMAND    PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME',
      'language_ 8869 issy    7u  IPv4 0x1234      0t0  TCP 127.0.0.1:57004 (LISTEN)',
      'language_ 8869 issy    8u  IPv4 0x5678      0t0  TCP 127.0.0.1:57005 (LISTEN)',
      'language_ 8869 issy    9u  IPv4 0x9999      0t0  TCP 127.0.0.1:57004 (LISTEN)',
    ].join('\n');

    expect(parseListeningPortsFromLsof(lsofOut)).toEqual([57004, 57005]);
  });

  it('Linux ss -tlnp 出力から対象PIDのポートを抽出する', () => {
    const ssOut = [
      'State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process',
      'LISTEN 0      4096   127.0.0.1:44123     0.0.0.0:*         users:(("language_server",pid=8869,fd=7))',
      'LISTEN 0      4096   127.0.0.1:9999      0.0.0.0:*         users:(("other",pid=1111,fd=3))',
    ].join('\n');

    expect(parseListeningPortsFromSs(ssOut, 8869)).toEqual([44123]);
  });

  it('環境変数エンドポイントはループバック以外（外部ホスト）を拒否する', () => {
    expect(
      parseEnvEndpoint({
        ANTIGRAVITY_LS_ADDRESS: 'https://127.0.0.1:5387',
        ANTIGRAVITY_CSRF_TOKEN: 'tok-abc',
      }),
    ).toEqual({
      protocol: 'https',
      port: 5387,
      csrfToken: 'tok-abc',
    });

    expect(
      parseEnvEndpoint({
        ANTIGRAVITY_LS_ADDRESS: 'https://evil.example.com:5387',
        ANTIGRAVITY_CSRF_TOKEN: 'tok-abc',
      }),
    ).toBeNull();
  });

  it('IDE組み込み拡張の hostEndpointProvider が有効なエンドポイントを返す場合、別プロセスの古い language_server より最優先で採用する', async () => {
    const fakeRunner: CommandRunner = {
      async run(file: string): Promise<string> {
        if (file === 'ps') {
          return '8869 /Applications/Antigravity.app/Contents/Resources/bin/language_server --override_ide_name antigravity --csrf_token legacy-tok';
        }
        return 'language_ 8869 user 7u IPv4 0x1 0t0 TCP 127.0.0.1:57004 (LISTEN)';
      },
    };

    const discovery = new LsDiscovery(
      fakeRunner,
      'darwin',
      () => ({}),
      async () => [{ protocol: 'http', port: 59977, csrfToken: 'ide-hub-tok' }],
    );

    const targets = await discovery.discoverTargets();
    expect(targets[0]).toEqual({
      protocol: 'http',
      port: 59977,
      csrfToken: 'ide-hub-tok',
    });
  });
});

describe('QuotaService caching & fallback', () => {
  it('最初に失敗したポートをスキップし、成功したエンドポイントをキャッシュして次回再利用する', async () => {
    let discoverCount = 0;
    const fakeRunner: CommandRunner = {
      async run(file: string): Promise<string> {
        if (file === 'ps') {
          discoverCount += 1;
          return '8869 /Applications/Antigravity.app/Contents/Resources/bin/language_server --override_ide_name antigravity --csrf_token tok1';
        }
        return 'language_ 8869 user 7u IPv4 0x1 0t0 TCP 127.0.0.1:57004 (LISTEN)';
      },
    };

    const calls: string[] = [];
    const fakeRpc: RpcTransport = {
      async callGetUserStatus(target) {
        calls.push(`${target.protocol}:${target.port}`);
        if (target.protocol === 'https') {
          throw new Error('TLS failure on plain HTTP port');
        }
        return {
          userStatus: {
            cascadeModelConfigData: {
              clientModelConfigs: [
                {
                  label: 'Gemini Pro',
                  quotaInfo: {
                    remainingFraction: 0.75,
                    resetTime: '2026-12-08T15:00:00Z',
                  },
                },
              ],
            },
          },
        };
      },
    };

    const discovery = new LsDiscovery(fakeRunner, 'darwin', () => ({}));
    const service = new QuotaService(discovery, fakeRpc);

    const first = await service.fetchQuotaSummary();
    expect(first.models[0]?.remainingPercent).toBe(75);
    expect(discoverCount).toBe(1);
    expect(calls).toEqual(['https:57004', 'http:57004']);

    // 2回目はキャッシュされた http:57004 に直接アクセスし、ps/lsof を再実行しない
    const second = await service.fetchQuotaSummary();
    expect(second.models[0]?.remainingPercent).toBe(75);
    expect(discoverCount).toBe(1);
    expect(calls).toEqual(['https:57004', 'http:57004', 'http:57004']);
  });

  it('キャッシュ済みエンドポイントが失敗（LS再起動等）した場合はキャッシュを破棄して再検出し復旧する', async () => {
    let currentPort = 57001;
    const fakeRunner: CommandRunner = {
      async run(file: string): Promise<string> {
        if (file === 'ps') {
          return '8869 /Applications/Antigravity.app/Contents/Resources/bin/language_server --override_ide_name antigravity --csrf_token tok1';
        }
        return `language_ 8869 user 7u IPv4 0x1 0t0 TCP 127.0.0.1:${currentPort} (LISTEN)`;
      },
    };

    const fakeRpc: RpcTransport = {
      async callGetUserStatus(target) {
        if (target.protocol !== 'http' || target.port !== currentPort) {
          throw new Error('ECONNREFUSED');
        }
        return {
          userStatus: {
            cascadeModelConfigData: {
              clientModelConfigs: [
                { label: 'Gemini Flash', quotaInfo: { remainingFraction: 0.5 } },
              ],
            },
          },
        };
      },
    };

    const service = new QuotaService(
      new LsDiscovery(fakeRunner, 'darwin', () => ({})),
      fakeRpc,
    );

    const first = await service.fetchQuotaSummary();
    expect(first.models[0]?.remainingPercent).toBe(50);

    // ポートが変わって旧キャッシュが失敗する状況をシミュレート
    currentPort = 58002;
    const recovered = await service.fetchQuotaSummary();
    expect(recovered.models[0]?.remainingPercent).toBe(50);
  });

  it('同時に複数回 fetchQuotaSummary が呼ばれた場合は Single-flight で1回の RPC に合流する', async () => {
    let rpcCallCount = 0;
    const fakeRunner: CommandRunner = {
      async run(file: string): Promise<string> {
        if (file === 'ps') {
          return '8869 /Applications/Antigravity.app/Contents/Resources/bin/language_server --csrf_token tok1';
        }
        return 'language_ 8869 user 7u IPv4 0x1 0t0 TCP 127.0.0.1:57005 (LISTEN)';
      },
    };

    const fakeRpc: RpcTransport = {
      async callGetUserStatus(target) {
        if (target.protocol === 'https') {
          throw new Error('use http');
        }
        rpcCallCount += 1;
        await new Promise((r) => setTimeout(r, 30));
        return {
          userStatus: {
            cascadeModelConfigData: {
              clientModelConfigs: [
                { label: 'Gemini Pro', quotaInfo: { remainingFraction: 0.9 } },
              ],
            },
          },
        };
      },
    };

    const service = new QuotaService(
      new LsDiscovery(fakeRunner, 'darwin', () => ({})),
      fakeRpc,
    );

    const [r1, r2, r3] = await Promise.all([
      service.fetchQuotaSummary(),
      service.fetchQuotaSummary(),
      service.fetchQuotaSummary(),
    ]);

    expect(rpcCallCount).toBe(1);
    expect(r1.models[0]?.remainingPercent).toBe(90);
    expect(r2).toBe(r1);
    expect(r3).toBe(r1);
  });

  it('LSプロセスが1つも見つからない場合、または全ポート失敗時は分かりやすいエラーを投げる', async () => {
    const emptyRunner: CommandRunner = {
      async run(): Promise<string> {
        return '';
      },
    };
    const emptyService = new QuotaService(
      new LsDiscovery(emptyRunner, 'darwin', () => ({})),
      { async callGetUserStatus() { return {}; } },
    );
    await expect(emptyService.fetchQuotaSummary()).rejects.toThrow(
      '実行中の Antigravity Language Server が見つかりませんでした。',
    );

    const failService = new QuotaService(
      new LsDiscovery(
        {
          async run(file) {
            return file === 'ps'
              ? '8869 /bin/language_server --csrf_token secret-xyz'
              : 'language_ 8869 u 7u IPv4 0x1 0t0 TCP 127.0.0.1:57005 (LISTEN)';
          },
        },
        'darwin',
        () => ({}),
      ),
      {
        async callGetUserStatus() {
          throw new Error('HTTP 503');
        },
      },
    );
    await expect(failService.fetchQuotaSummary()).rejects.toThrow(
      'Language Server からの残量取得に失敗しました (HTTP 503)',
    );
  });
});
