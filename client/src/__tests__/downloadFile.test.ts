import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EventEmitter } from 'events';
import { PassThrough, Readable } from 'stream';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../sysadminChannel', () => ({ appendSysadmin: vi.fn(), showSysadmin: vi.fn() }));
vi.mock('https', () => ({ get: vi.fn() }));

import * as https from 'https';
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

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-download-'));
  // A server that never answers: only the local file can end the download.
  vi.mocked(https.get).mockImplementation(() => fakeRequest() as never);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('a download whose file cannot be written', () => {
  it('ends with the reason instead of waiting forever', async () => {
    const manager = new VersionManager(new SysadminStorage()) as unknown as DownloadHost;
    // A folder where the file should go: opening it for writing fails at once.
    const target = path.join(tmpDir, 'GemStone.zip');
    fs.mkdirSync(target);

    await expect(
      manager.downloadFile(
        'https://example.invalid/GemStone.zip',
        target,
        { report: vi.fn() },
        new CancellationTokenSource().token as unknown as vscode.CancellationToken,
      ),
    ).rejects.toThrow(/EISDIR/);
  }, 2000);
});

/** The request https.get hands back; `stall` fires its no-progress timer as the socket would. */
function fakeRequest() {
  const request = Object.assign(new EventEmitter(), {
    destroy: vi.fn(),
    stallAfter: 0,
    stall: () => {},
    setTimeout(ms: number, onStall: () => void) {
      request.stallAfter = ms;
      request.stall = onStall;
      return request;
    },
  });
  return request;
}

/** A response from the mocked server: a status, headers, and a body to stream. */
function respond(statusCode: number, body = '', headers: Record<string, string> = {}) {
  return (url: string, onResponse: (res: unknown) => void) => {
    const response = Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers });
    // As http does: complete once the whole body has been read.
    response.on('end', () => Object.assign(response, { complete: true }));
    setImmediate(() => onResponse(Object.assign(response, { complete: false })));
    return fakeRequest() as never;
  };
}

/** A 200 whose body the test sends piece by piece, so it can act between pieces. */
function respondSlowly() {
  const body = Object.assign(new PassThrough(), {
    statusCode: 200,
    headers: { 'content-length': '6' },
    complete: false,
  });
  const request = fakeRequest();
  vi.mocked(https.get).mockImplementation(((url: string, onResponse: (res: unknown) => void) => {
    setImmediate(() => onResponse(body));
    return request;
  }) as never);
  return { body, request };
}

describe('a download whose file is refused partway or at the start', () => {
  const notAsRoot = process.getuid?.() === 0 ? it.skip : it;

  notAsRoot(
    'ends when an earlier copy of the file was left read-only',
    async () => {
      vi.mocked(https.get).mockImplementation(respond(200, 'zip bytes') as never);
      const target = path.join(tmpDir, 'GemStone.zip');
      fs.writeFileSync(target, 'old');
      fs.chmodSync(target, 0o444);

      await expect(download(target)).rejects.toThrow(/EACCES|EPERM/);
      fs.chmodSync(target, 0o644);
      expect(fs.readFileSync(target, 'utf-8')).toBe('old');
    },
    2000,
  );

  it.runIf(process.platform === 'linux' && fs.existsSync('/dev/full'))(
    'ends when the disk fills partway, removing what it wrote',
    async () => {
      vi.mocked(https.get).mockImplementation(respond(200, 'zip bytes') as never);
      // Writes to /dev/full fail as a full disk does; the link is what gets removed.
      const target = path.join(tmpDir, 'GemStone.zip');
      fs.symlinkSync('/dev/full', target);

      await expect(download(target)).rejects.toThrow(/ENOSPC/);
      await vi.waitFor(() => expect(fs.existsSync(target)).toBe(false));
      expect(fs.existsSync('/dev/full')).toBe(true);
    },
    2000,
  );
});

describe('a download that can be written', () => {
  it('writes the whole body to the file', async () => {
    vi.mocked(https.get).mockImplementation(respond(200, 'zip bytes') as never);
    const target = path.join(tmpDir, 'GemStone.zip');

    await download(target);

    expect(fs.readFileSync(target, 'utf-8')).toBe('zip bytes');
  });

  it('follows a redirect to where the file really is', async () => {
    vi.mocked(https.get)
      .mockImplementationOnce(
        respond(302, '', { location: 'https://mirror.invalid/x.zip' }) as never,
      )
      .mockImplementationOnce(respond(200, 'from the mirror') as never);
    const target = path.join(tmpDir, 'GemStone.zip');

    await download(target);

    expect(https.get).toHaveBeenLastCalledWith('https://mirror.invalid/x.zip', expect.anything());
    expect(fs.readFileSync(target, 'utf-8')).toBe('from the mirror');
  });

  it('says what the server answered when it is not the file, and leaves no file', async () => {
    vi.mocked(https.get).mockImplementation(respond(404) as never);
    const target = path.join(tmpDir, 'GemStone.zip');

    await expect(download(target)).rejects.toThrow(/HTTP 404/);
    // Removed once the file has closed, which can be just after the answer.
    await vi.waitFor(() => expect(fs.existsSync(target)).toBe(false));
  });

  it('on cancel before the server answers, says so and leaves no file', async () => {
    const target = path.join(tmpDir, 'GemStone.zip');
    const source = new CancellationTokenSource();
    const attempt = download(target, source);

    source.cancel();

    await expect(attempt).rejects.toThrow(/cancelled/i);
    expect(fs.existsSync(target)).toBe(false);
  });
});

describe('a download the network lets down', () => {
  const target = () => path.join(tmpDir, 'GemStone.zip');

  it('on cancel while following a redirect, says so and asks the second server nothing', async () => {
    const source = new CancellationTokenSource();
    vi.mocked(https.get).mockImplementation(((url: string, onResponse: (res: unknown) => void) => {
      setImmediate(() => {
        onResponse(
          Object.assign(Readable.from([]), {
            statusCode: 302,
            headers: { location: 'https://mirror.invalid/x.zip' },
          }),
        );
        // After the redirect is taken, before the file closes and the mirror is asked.
        source.cancel();
      });
      return fakeRequest();
    }) as never);

    await expect(download(target(), source)).rejects.toThrow(/cancelled/i);
    expect(https.get).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(target())).toBe(false);
  }, 2000);

  it('on cancel partway through, says so and leaves no file', async () => {
    const { body } = respondSlowly();
    const source = new CancellationTokenSource();
    const progress = { report: vi.fn() };
    const attempt = download(target(), source, progress);
    body.write('zip');
    await vi.waitFor(() => expect(progress.report).toHaveBeenCalledWith({ message: '50%' }));

    source.cancel();

    await expect(attempt).rejects.toThrow(/cancelled/i);
    expect(fs.existsSync(target())).toBe(false);
  }, 2000);

  it('when the connection drops partway, says to try again and leaves no file', async () => {
    const { body } = respondSlowly();
    const progress = { report: vi.fn() };
    const attempt = download(target(), undefined, progress);
    body.write('zip');
    await vi.waitFor(() => expect(progress.report).toHaveBeenCalled());

    body.destroy();

    await expect(attempt).rejects.toThrow(/dropped partway through.*try again/);
    expect(fs.existsSync(target())).toBe(false);
  }, 2000);

  it('when the body stops arriving, gives up after the stall time and says to try again', async () => {
    const { body, request } = respondSlowly();
    const progress = { report: vi.fn() };
    const attempt = download(target(), undefined, progress);
    body.write('zip');
    await vi.waitFor(() => expect(progress.report).toHaveBeenCalled());

    expect(request.stallAfter).toBe(DOWNLOAD_STALL_MS);
    request.stall();

    await expect(attempt).rejects.toThrow(/Nothing arrived .* for 60 seconds.*try again/i);
    expect(fs.existsSync(target())).toBe(false);
  }, 2000);

  it('when the server never answers, gives up after the stall time and says to try again', async () => {
    const request = fakeRequest();
    vi.mocked(https.get).mockImplementation(() => request as never);
    const attempt = download(target());
    await vi.waitFor(() => expect(request.stallAfter).toBe(DOWNLOAD_STALL_MS));

    request.stall();

    await expect(attempt).rejects.toThrow(/Nothing arrived .*try again/i);
    expect(fs.existsSync(target())).toBe(false);
  }, 2000);

  it('when the server cannot be reached, names it, says to try again and leaves no file', async () => {
    const request = fakeRequest();
    vi.mocked(https.get).mockImplementation(() => request as never);
    const attempt = download(target());

    request.emit(
      'error',
      Object.assign(new Error('getaddrinfo ENOTFOUND example.invalid'), {
        code: 'ENOTFOUND',
      }),
    );

    await expect(attempt).rejects.toThrow(/could not reach example\.invalid.*ENOTFOUND.*try again/);
    expect(fs.existsSync(target())).toBe(false);
  }, 2000);
});

function download(
  target: string,
  source = new CancellationTokenSource(),
  progress = { report: vi.fn() },
): Promise<void> {
  const manager = new VersionManager(new SysadminStorage()) as unknown as DownloadHost;
  return manager.downloadFile(
    'https://example.invalid/GemStone.zip',
    target,
    progress,
    source.token as unknown as vscode.CancellationToken,
  );
}
