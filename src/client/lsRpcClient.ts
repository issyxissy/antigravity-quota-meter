import * as http from 'node:http';
import * as https from 'node:https';
import type { LsEndpointTarget } from '../discovery/lsDiscovery.js';

const GET_USER_STATUS_PATH = '/exa.language_server_pb.LanguageServerService/GetUserStatus';
const STRICT_LOOPBACK_HOST = '127.0.0.1';
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB 上限

// ローカルループバック 127.0.0.1 専用の自己署名証明書許容 Agent（グローバル TLS 設定は一切変更しない）
const loopbackHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: false,
});

export class LsRpcError extends Error {
  public readonly statusCode?: number;

  public constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'LsRpcError';
    this.statusCode = statusCode;
  }
}

export interface RpcTransport {
  callGetUserStatus(target: LsEndpointTarget, timeoutMs?: number): Promise<unknown>;
}

export class LoopbackRpcClient implements RpcTransport {
  public async callGetUserStatus(
    target: LsEndpointTarget,
    timeoutMs = 2500,
  ): Promise<unknown> {
    if (!Number.isInteger(target.port) || target.port <= 0 || target.port > 65535) {
      throw new LsRpcError('Invalid loopback port number');
    }

    const requestBody = JSON.stringify({
      metadata: {
        ideName: 'antigravity',
        extensionName: 'antigravity',
        locale: 'ja',
      },
    });

    return new Promise<unknown>((resolve, reject) => {
      const transport = target.protocol === 'https' ? https : http;
      const options: https.RequestOptions = {
        hostname: STRICT_LOOPBACK_HOST,
        port: target.port,
        path: GET_USER_STATUS_PATH,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'Content-Length': Buffer.byteLength(requestBody, 'utf8'),
          'x-codeium-csrf-token': target.csrfToken,
        },
        agent: target.protocol === 'https' ? loopbackHttpsAgent : undefined,
      };

      let settled = false;
      const finishError = (err: Error): void => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      const req = transport.request(options, (res) => {
        const statusCode = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let totalBytes = 0;

        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_RESPONSE_BYTES) {
            req.destroy();
            finishError(new LsRpcError('Response exceeded maximum allowed size'));
            return;
          }
          chunks.push(chunk);
        });

        res.on('error', () => {
          finishError(new LsRpcError('Failed to read response from local Language Server'));
        });

        res.on('end', () => {
          if (settled) {
            return;
          }
          if (statusCode < 200 || statusCode >= 300) {
            finishError(
              new LsRpcError(
                `Language Server returned HTTP ${statusCode}`,
                statusCode,
              ),
            );
            return;
          }

          try {
            const rawText = Buffer.concat(chunks).toString('utf8');
            const parsed: unknown = JSON.parse(rawText);
            settled = true;
            resolve(parsed);
          } catch {
            finishError(new LsRpcError('Invalid JSON received from Language Server'));
          }
        });
      });

      req.setTimeout(timeoutMs, () => {
        req.destroy();
        finishError(new LsRpcError('Request to local Language Server timed out'));
      });

      req.on('error', (err) => {
        // CSRF トークン等の秘匿情報は一切含めず、一般的なネットワークエラーコードのみ記録する
        const code = (err as NodeJS.ErrnoException).code ?? 'NETWORK_ERROR';
        finishError(new LsRpcError(`Connection to local Language Server failed (${code})`));
      });

      req.write(requestBody);
      req.end();
    });
  }
}
