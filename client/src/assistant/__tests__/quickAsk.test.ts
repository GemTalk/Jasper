import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { QUICK_ASK_TOOLS, quickAskArgs, quickAskMessage, quickEvent } from '../quickAsk';

const line = (o: object) => JSON.stringify(o);

describe('a quick question asked from a diagram', () => {
  it('lets Claude only read the stone: no tool that changes code, commits or runs code', () => {
    for (const changes of ['commit', 'abort', 'compile_method', 'execute_code', 'delete_method']) {
      expect(QUICK_ASK_TOOLS).not.toContain('mcp__jasper__' + changes);
    }

    const args = quickAskArgs('Why?', {});

    expect(
      args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--permission-prompts')),
    ).toEqual(QUICK_ASK_TOOLS);
    expect(args).toContain('--no-session-persistence');
    expect(args[args.indexOf('--tools') + 1]).toBe('');
  });

  it('sends what the diagram shows ahead of the question', () => {
    expect(quickAskMessage('What is it?', 'Cards about orders.')).toBe(
      'Cards about orders.\n\nTheir question: What is it?',
    );
  });

  it('reads the answer as it streams, the tools it reads with, and the final answer', () => {
    expect(
      quickEvent(
        line({
          type: 'stream_event',
          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'A path' } },
        }),
      ),
    ).toEqual({ kind: 'text', text: 'A path' });
    expect(
      quickEvent(
        line({
          type: 'stream_event',
          event: {
            type: 'content_block_start',
            content_block: { type: 'tool_use', name: 'mcp__jasper__get_method_source' },
          },
        }),
      ),
    ).toEqual({ kind: 'reading', tool: 'get_method_source' });
    expect(quickEvent(line({ type: 'result', subtype: 'success', result: 'Done.' }))).toEqual({
      kind: 'done',
      text: 'Done.',
    });
  });

  it('reports a failed answer as an error, and ignores lines it does not know', () => {
    expect(
      quickEvent(line({ type: 'result', subtype: 'error_max_turns', is_error: true })),
    ).toEqual({ kind: 'done', text: '', error: 'error_max_turns' });
    expect(quickEvent(line({ type: 'system', subtype: 'init' }))).toBeUndefined();
    expect(quickEvent('not json')).toBeUndefined();
  });
});
