import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
import * as vscode from 'vscode';
import { savesAsPromises } from '../gemstoneFileSystemProvider';

function provider(write: () => void): vscode.FileSystemProvider {
  return {
    onDidChangeFile: vi.fn(),
    watch: vi.fn(() => ({ dispose() {} })),
    stat: vi.fn(() => ({ type: vscode.FileType.File, ctime: 0, mtime: 0, size: 0 })),
    readDirectory: vi.fn(() => []),
    createDirectory: vi.fn(),
    readFile: vi.fn(() => new Uint8Array([1])),
    writeFile: vi.fn(write),
    delete: vi.fn(),
    rename: vi.fn(),
  };
}

const uri = vscode.Uri.parse('gemstone://1/Globals/Array/instance/accessing/new-method');
const options = { create: true, overwrite: true };

describe('the GemStone file system as VS Code is given it', () => {
  it('answers a failed save as a rejected promise, never a throw, so later saves of that file still run', async () => {
    const fs = savesAsPromises(
      provider(() => {
        throw new Error('Jasper was still reading from this session');
      }),
    );

    let answer: unknown;
    const call = () => (answer = fs.writeFile(uri, new Uint8Array(), options));

    expect(call).not.toThrow();
    await expect(answer).rejects.toThrow('Jasper was still reading from this session');
  });

  it('answers a save that worked as a promise that resolves', async () => {
    const inner = provider(() => {});
    const fs = savesAsPromises(inner);

    await fs.writeFile(uri, new Uint8Array([7]), options);

    expect(inner.writeFile).toHaveBeenCalledWith(uri, new Uint8Array([7]), options);
  });

  it('passes every other call straight through to the provider', () => {
    const inner = provider(() => {});
    const fs = savesAsPromises(inner);

    fs.stat(uri);
    fs.readFile(uri);
    fs.readDirectory(uri);

    expect(fs.onDidChangeFile).toBe(inner.onDidChangeFile);
    expect(inner.stat).toHaveBeenCalledWith(uri);
    expect(inner.readFile).toHaveBeenCalledWith(uri);
    expect(inner.readDirectory).toHaveBeenCalledWith(uri);
  });
});
