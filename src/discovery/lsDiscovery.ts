import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface LsCandidateProcess {
  pid: number;
  csrfToken: string;
  extensionServerPort?: number;
  isAntigravity: boolean;
}

export interface LsEndpointTarget {
  protocol: 'http' | 'https';
  port: number;
  csrfToken: string;
}

export type EndpointProvider = () => Promise<readonly LsEndpointTarget[]>;

export interface CommandRunner {
  run(file: string, args: readonly string[]): Promise<string>;
}

export class DefaultCommandRunner implements CommandRunner {
  public async run(file: string, args: readonly string[]): Promise<string> {
    const { stdout } = await execFileAsync(file, [...args], {
      timeout: 3000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout;
  }
}

/**
 * `ps -ax -o pid=,command=` の出力文字列から Antigravity Language Server プロセス候補を抽出する。
 * Node の一時スクリプト等の誤マッチを防ぐため、実行バイナリ名に `language_server` を含むプロセスのみを対象とする。
 */
export function parsePsOutput(psOutput: string): LsCandidateProcess[] {
  const candidates: LsCandidateProcess[] = [];
  const lines = psOutput.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed === '') {
      continue;
    }

    const firstSpaceIdx = trimmed.search(/\s/);
    if (firstSpaceIdx <= 0) {
      continue;
    }

    const pidStr = trimmed.slice(0, firstSpaceIdx);
    const pid = Number.parseInt(pidStr, 10);
    if (!Number.isInteger(pid) || pid <= 0) {
      continue;
    }

    const commandLine = trimmed.slice(firstSpaceIdx).trim();
    // 最初のフラグ " --" 直前（フラグがない場合は行全体）を実行パス候補とし、空白を含むディレクトリにも対応する
    const firstFlagIdx = commandLine.indexOf(' --');
    const executablePath = (
      firstFlagIdx >= 0 ? commandLine.slice(0, firstFlagIdx) : commandLine.split(/\s+/)[0] ?? ''
    )
      .trim()
      .replace(/^["']|["']$/g, '');
    const executableBase = executablePath.split(/[\\/]/).pop() ?? '';
    if (!executableBase.toLowerCase().startsWith('language_server')) {
      continue;
    }

    const tokenMatch = commandLine.match(/--csrf_token(?:=|\s+)([^\s"']+)/);
    const csrfToken = tokenMatch?.[1];
    if (!csrfToken) {
      continue;
    }

    const extPortMatch = commandLine.match(/--extension_server_port(?:=|\s+)(\d+)/);
    const extPort = extPortMatch?.[1] ? Number.parseInt(extPortMatch[1], 10) : undefined;
    const validExtPort =
      extPort !== undefined && extPort > 0 && extPort <= 65535 ? extPort : undefined;

    const lowerCmd = commandLine.toLowerCase();
    const isAntigravity =
      lowerCmd.includes('antigravity') || lowerCmd.includes('--app_data_dir antigravity');

    candidates.push({
      pid,
      csrfToken,
      extensionServerPort: validExtPort,
      isAntigravity,
    });
  }

  // Antigravity フラグを持つプロセスを優先し、新しい PID を先に試す
  candidates.sort((a, b) => {
    if (a.isAntigravity !== b.isAntigravity) {
      return a.isAntigravity ? -1 : 1;
    }
    return b.pid - a.pid;
  });

  return candidates;
}

/**
 * `lsof -nP -iTCP -sTCP:LISTEN -a -p <PID>` または `ss -tlnp` 出力からローカル待受ポート番号を抽出する。
 */
export function parseListeningPortsFromLsof(lsofOutput: string): number[] {
  const ports = new Set<number>();
  const regex = /(?:127\.0\.0\.1|localhost|\[::1\]|\*):(\d+)\s*\(LISTEN\)/gi;
  for (const match of lsofOutput.matchAll(regex)) {
    const port = Number.parseInt(match[1] ?? '', 10);
    if (Number.isInteger(port) && port > 0 && port <= 65535) {
      ports.add(port);
    }
  }
  return [...ports];
}

export function parseListeningPortsFromSs(ssOutput: string, pid: number): number[] {
  const ports = new Set<number>();
  const pidMarker = `pid=${pid},`;
  for (const line of ssOutput.split(/\r?\n/)) {
    if (!line.includes(pidMarker)) {
      continue;
    }
    const addrMatch = line.match(/(?:127\.0\.0\.1|\[::1\]|\*|0\.0\.0\.0):(\d+)\b/);
    if (addrMatch?.[1]) {
      const port = Number.parseInt(addrMatch[1], 10);
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        ports.add(port);
      }
    }
  }
  return [...ports];
}

/**
 * 環境変数（ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN）が存在する場合にエンドポイント候補を構築する。
 * セキュリティ上、127.0.0.1 / localhost 以外のホストは拒否する。
 */
export function parseEnvEndpoint(
  env: NodeJS.ProcessEnv = process.env,
): LsEndpointTarget | null {
  const rawAddress = env['ANTIGRAVITY_LS_ADDRESS']?.trim();
  const csrfToken = env['ANTIGRAVITY_CSRF_TOKEN']?.trim();
  if (!rawAddress || !csrfToken) {
    return null;
  }

  const withScheme =
    rawAddress.startsWith('http://') || rawAddress.startsWith('https://')
      ? rawAddress
      : `http://${rawAddress}`;

  try {
    const url = new URL(withScheme);
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      return null;
    }
    const port = Number.parseInt(url.port, 10);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      return null;
    }
    const protocol = url.protocol === 'https:' ? 'https' : 'http';
    return { protocol, port, csrfToken };
  } catch {
    return null;
  }
}

export class LsDiscovery {
  private readonly runner: CommandRunner;
  private readonly platform: NodeJS.Platform;
  private readonly envProvider: () => NodeJS.ProcessEnv;
  private readonly hostEndpointProvider?: EndpointProvider;

  public constructor(
    runner: CommandRunner = new DefaultCommandRunner(),
    platform: NodeJS.Platform = process.platform,
    envProvider: () => NodeJS.ProcessEnv = () => process.env,
    hostEndpointProvider?: EndpointProvider,
  ) {
    this.runner = runner;
    this.platform = platform;
    this.envProvider = envProvider;
    this.hostEndpointProvider = hostEndpointProvider;
  }

  /**
   * Language Server への接続候補リストを優先度順に列挙する。
   * 1. Antigravity IDE 組み込み拡張 (google.google-antigravity) の公開 API (agy --hub)
   * 2. 環境変数 (ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN)
   * 3. ローカルの language_server プロセス検出フォールバック
   */
  public async discoverTargets(
    env: NodeJS.ProcessEnv = this.envProvider(),
  ): Promise<LsEndpointTarget[]> {
    const targets: LsEndpointTarget[] = [];
    const seen = new Set<string>();

    const addTarget = (protocol: 'http' | 'https', port: number, csrfToken: string): void => {
      if (!Number.isInteger(port) || port <= 0 || port > 65535 || !csrfToken) {
        return;
      }
      const key = `${protocol}:${port}`;
      if (!seen.has(key)) {
        seen.add(key);
        targets.push({ protocol, port, csrfToken });
      }
    };

    if (this.hostEndpointProvider) {
      try {
        const hostTargets = await this.hostEndpointProvider();
        for (const t of hostTargets) {
          addTarget(t.protocol, t.port, t.csrfToken);
        }
      } catch {
        // ホスト拡張 API が未初期化の場合は後続のフォールバックへ進む
      }
    }

    const envTarget = parseEnvEndpoint(env);
    if (envTarget) {
      addTarget(envTarget.protocol, envTarget.port, envTarget.csrfToken);
    }

    if (this.platform !== 'darwin' && this.platform !== 'linux') {
      return targets;
    }

    let psOutput: string;
    try {
      psOutput = await this.runner.run('ps', ['-ax', '-o', 'pid=,command=']);
    } catch {
      return targets;
    }

    const candidates = parsePsOutput(psOutput);
    for (const candidate of candidates) {
      const ports = await this.findListeningPorts(candidate.pid);
      if (candidate.extensionServerPort && !ports.includes(candidate.extensionServerPort)) {
        ports.push(candidate.extensionServerPort);
      }

      // HTTP ポートが通れば TLS ハンドシェイク不要のため HTTP・HTTPS 両方を試行候補に入れる
      for (const port of ports) {
        addTarget('https', port, candidate.csrfToken);
        addTarget('http', port, candidate.csrfToken);
      }
    }

    return targets;
  }

  private async findListeningPorts(pid: number): Promise<number[]> {
    try {
      const lsofOut = await this.runner.run('lsof', [
        '-nP',
        '-iTCP',
        '-sTCP:LISTEN',
        '-a',
        '-p',
        String(pid),
      ]);
      const ports = parseListeningPortsFromLsof(lsofOut);
      if (ports.length > 0) {
        return ports;
      }
    } catch {
      // lsof が利用できない環境（一部 Linux 等）では ss にフォールバック
    }

    if (this.platform === 'linux') {
      try {
        const ssOut = await this.runner.run('ss', ['-tlnp']);
        return parseListeningPortsFromSs(ssOut, pid);
      } catch {
        return [];
      }
    }

    return [];
  }
}
