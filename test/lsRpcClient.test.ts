import * as http from 'node:http';
import * as https from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { LoopbackRpcClient } from '../src/client/lsRpcClient.js';

describe('LoopbackRpcClient', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (srv) =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
          }),
      ),
    );
  });

  function listenLoopback(
    handler: http.RequestListener,
  ): Promise<{ server: http.Server; port: number }> {
    return new Promise((resolve, reject) => {
      const server = http.createServer(handler);
      servers.push(server);
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        resolve({ server, port: addr.port });
      });
    });
  }

  it('グローバル https.globalAgent の TLS 検証設定を汚染していないことを保証する', () => {
    expect(process.env['NODE_TLS_REJECT_UNAUTHORIZED']).toBeUndefined();
    expect(https.globalAgent.options.rejectUnauthorized).not.toBe(false);
  });

  it('不正なポート番号を指定した場合は即座に拒否する', async () => {
    const client = new LoopbackRpcClient();
    await expect(
      client.callGetUserStatus({ protocol: 'http', port: 0, csrfToken: 'secret-tok' }),
    ).rejects.toThrow('Invalid loopback port number');
    await expect(
      client.callGetUserStatus({ protocol: 'http', port: 70000, csrfToken: 'secret-tok' }),
    ).rejects.toThrow('Invalid loopback port number');
  });

  it('127.0.0.1 に対して Connect-RPC ヘッダと CSRF トークンを付与して POST し JSON を返す', async () => {
    let receivedHeaders: http.IncomingHttpHeaders = {};
    let receivedPath = '';
    const { port } = await listenLoopback((req, res) => {
      receivedHeaders = req.headers;
      receivedPath = req.url ?? '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ userStatus: { ok: true } }));
    });

    const client = new LoopbackRpcClient();
    const result = await client.callGetUserStatus({
      protocol: 'http',
      port,
      csrfToken: 'my-csrf-secret-value',
    });

    expect(receivedPath).toBe('/exa.language_server_pb.LanguageServerService/GetUserStatus');
    expect(receivedHeaders['connect-protocol-version']).toBe('1');
    expect(receivedHeaders['x-codeium-csrf-token']).toBe('my-csrf-secret-value');
    expect(result).toEqual({ userStatus: { ok: true } });
  });

  it('非2xxステータス・不正JSON・2MiB超過・タイムアウト・接続拒否時にエラーを投げ、かつCSRFトークンを一切エラー文に漏らさない', async () => {
    const secretToken = 'SUPER_SECRET_CSRF_TOKEN_DO_NOT_LEAK';
    const client = new LoopbackRpcClient();

    // 1. HTTP 403
    const { port: port403 } = await listenLoopback((_req, res) => {
      res.writeHead(403);
      res.end('Forbidden');
    });
    await expect(
      client.callGetUserStatus({ protocol: 'http', port: port403, csrfToken: secretToken }),
    ).rejects.toSatisfy((err: Error) => {
      expect(err.message).toContain('HTTP 403');
      expect(err.message).not.toContain(secretToken);
      return true;
    });

    // 2. 不正 JSON
    const { port: portBadJson } = await listenLoopback((_req, res) => {
      res.writeHead(200);
      res.end('not-a-json');
    });
    await expect(
      client.callGetUserStatus({ protocol: 'http', port: portBadJson, csrfToken: secretToken }),
    ).rejects.toSatisfy((err: Error) => {
      expect(err.message).toContain('Invalid JSON');
      expect(err.message).not.toContain(secretToken);
      return true;
    });

    // 3. 2MiB サイズ上限超過
    const { port: portHuge } = await listenLoopback((_req, res) => {
      res.writeHead(200);
      res.write(Buffer.alloc(2 * 1024 * 1024 + 1024, 'a'));
      res.end();
    });
    await expect(
      client.callGetUserStatus({ protocol: 'http', port: portHuge, csrfToken: secretToken }),
    ).rejects.toSatisfy((err: Error) => {
      expect(err.message).toContain('exceeded maximum allowed size');
      expect(err.message).not.toContain(secretToken);
      return true;
    });

    // 4. タイムアウト
    const { port: portSlow } = await listenLoopback((_req, _res) => {
      // 応答を返さずタイムアウトさせる
    });
    await expect(
      client.callGetUserStatus(
        { protocol: 'http', port: portSlow, csrfToken: secretToken },
        80,
      ),
    ).rejects.toSatisfy((err: Error) => {
      expect(err.message).toContain('timed out');
      expect(err.message).not.toContain(secretToken);
      return true;
    });

    // 5. 接続拒否（閉じたポート）
    const { server: closedServer, port: closedPort } = await listenLoopback((_req, res) => {
      res.end();
    });
    await new Promise<void>((resolve) => closedServer.close(() => resolve()));
    await expect(
      client.callGetUserStatus({ protocol: 'http', port: closedPort, csrfToken: secretToken }),
    ).rejects.toSatisfy((err: Error) => {
      expect(err.message).toContain('Connection to local Language Server failed');
      expect(err.message).not.toContain(secretToken);
      return true;
    });
  });
});
