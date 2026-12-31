import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { __resetConfig, __setConfig } from '../../__mocks__/vscode';
import { locateClaudeWith } from '../assistantPanel';
import type { FoundClaude } from '../findClaude';

const claudeAt = (path: string): FoundClaude => ({
  path,
  from: 'path',
  command: path,
  prefix: [],
  viaNode: false,
});
const fromShell = claudeAt('/shell/bin/claude');
/** Finds Claude only where the login shell says it is. */
const search = (shellPath: string | undefined) =>
  shellPath === '/shell/bin' ? fromShell : undefined;

describe('finding Claude Code for the chat and for quick questions alike', () => {
  beforeEach(() => __resetConfig());

  it('asks the login shell when the PATH and the usual folders have none', async (ctx) => {
    ctx.skip(process.platform === 'win32', 'Windows has no login shell to ask');
    const askShell = vi.fn(async () => ({ path: '/shell/bin', timedOut: false }));

    const { found } = await locateClaudeWith(askShell, search);

    expect(found).toBe(fromShell);
  });

  it('does not ask the shell when Claude is found at once, or the user named where it is', async () => {
    const askShell = vi.fn(async () => ({ path: '/shell/bin', timedOut: false }));
    const onPath = claudeAt('/usr/bin/claude');

    const first = await locateClaudeWith(askShell, () => onPath);
    __setConfig('jasper.assistant', 'claudePath', '/missing/claude');
    const second = await locateClaudeWith(askShell, () => undefined);

    expect(first.found).toBe(onPath);
    expect(second.found).toBeUndefined();
    expect(askShell).not.toHaveBeenCalled();
  });

  it('says when the login shell ran out of time', async (ctx) => {
    ctx.skip(process.platform === 'win32', 'Windows has no login shell to ask');
    const { shellTimedOut } = await locateClaudeWith(
      async () => ({ path: undefined, timedOut: true }),
      search,
    );

    expect(shellTimedOut).toBe(true);
  });
});
