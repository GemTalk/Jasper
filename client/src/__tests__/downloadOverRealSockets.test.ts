import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import type { AddressInfo } from 'net';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../sysadminChannel', () => ({ appendSysadmin: vi.fn(), showSysadmin: vi.fn() }));

/** The stall time the download asked for, before it was shortened for the test. */
const asked = vi.hoisted(() => ({ stallMs: 0 }));

// Plain http on a local port, with Node's own sockets, responses and timers: the
// download treats https the same way past the handshake. Only the stall time is
// shortened, so a test need not wait the real minute.
vi.mock('https', async () => {
  const realHttp = await vi.importActual<typeof import('http')>('http');
  return {
    get: (url: string, onResponse: (res: http.IncomingMessage) => void) => {
      const request = realHttp.get(url.replace(/^https:/, 'http:'), onResponse);
      const setTimeout = request.setTimeout.bind(request);
      request.setTimeout = (ms: number, onStall?: () => void) => {
        asked.stallMs = ms;
        return setTimeout(200, onStall);
      };
      return request;
    },
  };
});

import type * as vscode from 'vscode';
import { CancellationTokenSource } from '../__mocks__/vscode';
import { SysadminStorage } from '../sysadminStorage';
import { DOWNLOAD_STALL_MS, VersionManager } from '../manager/versionManager';

type DownloadHost = {
  downloadFile(
    url: string,
    targetPath: string,
    progress: vscode.Progress<{ message?: string }>,
    token: vscode.CancellationToken,
  ): Promise<void>;
};

let tmpDir: string;
let server: http.Server;
let target: string;

/** Start a server that answers every request with `handle`, and return its download URL. */
async function serve(handle: http.RequestListener): Promise<string> {
  server = http.createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `https://127.0.0.1:${(server.address() as AddressInfo).port}/GemStone.zip`;
}

function download(url: string, source = new CancellationTokenSource()): Promise<void> {
  const manager = new VersionManager(new SysadminStorage()) as unknown as DownloadHost;
  return manager.downloadFile(
    url,
    target,
    { report: vi.fn() },
    source.token as unknown as vscode.CancellationToken,
  );
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-socket-download-'));
  target = path.join(tmpDir, 'GemStone.zip');
  asked.stallMs = 0;
});

afterEach(async () => {
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('a download over a real connection', () => {
  it('writes the whole file when the server sends it all', async () => {
    const url = await serve((req, res) => {
      res.writeHead(200, { 'content-length': '9' });
      res.end('zip bytes');
    });

    await download(url);

    expect(fs.readFileSync(target, 'utf-8')).toBe('zip bytes');
  }, 5000);

  it('says to try again, and leaves no file, when the server drops the connection partway', async () => {
    const url = await serve((req, res) => {
      res.writeHead(200, { 'content-length': '1000' });
      res.write('the first part');
      setTimeout(() => res.socket?.destroy(), 50);
    });

    await expect(download(url)).rejects.toThrow(/dropped partway through.*try again/);
    expect(fs.existsSync(target)).toBe(false);
  }, 5000);

  it('says to try again, and leaves no file, when the server goes silent partway', async () => {
    const url = await serve((req, res) => {
      res.writeHead(200, { 'content-length': '1000' });
      res.write('the first part');
    });

    await expect(download(url)).rejects.toThrow(/Nothing arrived from 127\.0\.0\.1.*try again/i);
    expect(asked.stallMs).toBe(DOWNLOAD_STALL_MS);
    expect(fs.existsSync(target)).toBe(false);
  }, 5000);

  it('says to try again when the server never answers', async () => {
    const url = await serve(() => {});

    await expect(download(url)).rejects.toThrow(/Nothing arrived .*try again/i);
    expect(fs.existsSync(target)).toBe(false);
  }, 5000);

  it('says to try again when nothing is listening', async () => {
    const url = await serve(() => {});
    await new Promise((resolve) => server.close(resolve));

    await expect(download(url)).rejects.toThrow(
      /could not reach 127\.0\.0\.1.*ECONNREFUSED.*try again/,
    );
    expect(fs.existsSync(target)).toBe(false);
  }, 5000);

  it('on cancel partway through, says so and leaves no file', async () => {
    const source = new CancellationTokenSource();
    const url = await serve((req, res) => {
      res.writeHead(200, { 'content-length': '1000' });
      res.write('the first part', () => setTimeout(() => source.cancel(), 50));
    });

    await expect(download(url, source)).rejects.toThrow(/cancelled/i);
    expect(fs.existsSync(target)).toBe(false);
  }, 5000);
});
