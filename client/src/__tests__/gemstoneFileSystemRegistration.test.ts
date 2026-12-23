import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

// Activation is too big to run in a unit test, so this reads it: the gemstone: file system must
// reach VS Code through registerGemStoneFileSystem, whose saves never throw.
const extensionSource = fs.readFileSync(path.join(__dirname, '..', 'extension.ts'), 'utf8');

describe('registering the gemstone: file system at activation', () => {
  it('goes through the registration whose failed saves reject rather than throw', () => {
    expect(extensionSource).toContain('registerGemStoneFileSystem(gemstoneFs)');
    expect(extensionSource).not.toMatch(/registerFileSystemProvider\(\s*'gemstone'/);
  });
});
