import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
const spawned = vi.hoisted(() => [] as { args: string[]; child: FakeChild }[]);
vi.mock('child_process', () => ({
  spawn: (_cmd: string, args: string[]) => {
    const child = new FakeChild();
    spawned.push({ args, child });
    return child;
  },
}));

import type { FoundClaude } from '../findClaude';
import { QUICK_ASK_TOOLS, QuickAsk, quickAskArgs, quickAskMessage, quickEvent } from '../quickAsk';

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  written = '';
  kill = vi.fn(() => true);
  constructor() {
    super();
    this.stdin.on('data', (d: Buffer) => (this.written += d.toString()));
  }
}

const claude: FoundClaude = {
  path: 'claude',
  from: 'path',
  command: 'claude',
  prefix: [],
  viaNode: false,
};

function quickAsk(): QuickAsk {
  return new QuickAsk({
    findClaude: () => claude,
    proxyScriptPath: __filename,
    socketPath: () => '/tmp/jasper.sock',
  });
}

const line = (o: object) => JSON.stringify(o);

describe('a quick question asked from a diagram', () => {
  it('lets Claude only read the stone: no tool that changes code, commits or runs code, tests included', () => {
    expect(QUICK_ASK_TOOLS).toEqual(
      [
        'describe_class',
        'export_class_source',
        'find_implementors',
        'find_references_to',
        'find_senders',
        'find_starting_points',
        'get_class_definition',
        'get_class_hierarchy',
        'get_method_source',
        'list_all_classes',
        'list_classes',
        'list_dictionaries',
        'list_dictionary_entries',
        'list_methods',
        'list_test_classes',
        'search_method_source',
        'status',
      ].map((t) => 'mcp__jasper__' + t),
    );

    const args = quickAskArgs({});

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

  it('sends the question on its input, never on the command line, where others could read it', async () => {
    spawned.length = 0;
    const secret = 'Why does Payroll>>raise: pay twice?';

    await quickAsk().ask({}, 1, secret, 'The code: raise: x', () => {});

    expect(spawned[0].args.join(' ')).not.toContain('Payroll');
    expect(spawned[0].child.written).toBe(quickAskMessage(secret, 'The code: raise: x'));
  });

  it('stops every question still being answered when it is closed down', async () => {
    spawned.length = 0;
    const quick = quickAsk();
    await quick.ask({}, 1, 'One?', '', () => {});
    await quick.ask({}, 2, 'Two?', '', () => {});

    quick.dispose();

    expect(spawned.map((s) => s.child.kill.mock.calls.length)).toEqual([1, 1]);
  });

  it('waits while Claude Code is looked for, and starts nothing for a question stopped meanwhile', async () => {
    spawned.length = 0;
    let found: (c: FoundClaude) => void = () => {};
    const looked = new Promise<FoundClaude>((r) => (found = r));
    const quick = new QuickAsk({
      findClaude: () => looked,
      proxyScriptPath: __filename,
      socketPath: () => '/tmp/jasper.sock',
    });
    const kept = {};
    const stopped = {};
    const one = quick.ask(kept, 1, 'One?', '', () => {});
    const two = quick.ask(stopped, 2, 'Two?', '', () => {});

    quick.stop(stopped);
    found(claude);
    await Promise.all([one, two]);

    expect(spawned).toHaveLength(1);
    expect(spawned[0].child.written).toContain('One?');
  });

  it('answers with the reason when looking for Claude Code fails, rather than leaving the pop-up waiting', async () => {
    const replies: unknown[] = [];
    const quick = new QuickAsk({
      findClaude: () => Promise.reject(new Error('spawn /bin/zsh EACCES')),
      proxyScriptPath: __filename,
      socketPath: () => '/tmp/jasper.sock',
    });

    await quick.ask({}, 3, 'Why?', '', (r) => replies.push(r));

    expect(replies).toEqual([
      expect.objectContaining({
        command: 'quickDone',
        id: 3,
        error: expect.stringContaining('EACCES'),
      }),
    ]);
  });
});
