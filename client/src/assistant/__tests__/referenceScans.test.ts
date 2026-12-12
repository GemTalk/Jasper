import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
import * as vscode from 'vscode';
import type { ActiveSession } from '../../activeSession';
import { NbCancelledError } from '../../nbRunner';
import type { Chart } from '../answerFormats';
import {
  ABORT_AND_SCAN,
  COMMIT_AND_SCAN,
  type ReferenceScanDeps,
  showReferenceScan,
} from '../referenceScans';

const session = { id: 4 } as unknown as ActiveSession;

const REFERENCES = 'ok\t24\nOrder\t202\tUserGlobals\t12\t0\t\nend\t1\n';
const PATH = 'ok\t\n5\tSet\t(element)\ta Set\n9\tOrder\t-\tan Order\nend\t2\n';

/** A stone whose scans answer `scans` in turn, and whose object is committed or not. */
function stone(scans: string[], committed = true) {
  const queue = [...scans];
  return vi.fn(async (code: string) => {
    if (code.includes('isCommitted')) return committed ? '9 ' : '';
    return queue.shift() ?? '';
  });
}

function deps(
  execute: (code: string) => Promise<string>,
  over: {
    isImmediate?: () => boolean;
    commit?: Mock<(s: ActiveSession) => Promise<boolean>>;
  } = {},
) {
  return {
    executor: () => execute,
    isImmediate: over.isImmediate ?? (() => false),
    commit: over.commit ?? vi.fn<(s: ActiveSession) => Promise<boolean>>(async () => true),
    abort: vi.fn<(s: ActiveSession) => Promise<void>>(async () => {}),
    describe: () => ({ className: 'Order', printString: 'an Order' }),
    show: vi.fn<(chart: Chart, s: ActiveSession) => void>(),
  } satisfies ReferenceScanDeps;
}

const chose = (button: string | undefined) =>
  vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(button as never);

beforeEach(() => {
  vi.mocked(vscode.window.showWarningMessage).mockReset();
  vi.mocked(vscode.window.showInformationMessage).mockReset();
  vi.mocked(vscode.window.showErrorMessage).mockReset();
});

describe('showing what points at an object, or why it is alive, from an inspector', () => {
  it("opens the reference graph and the path to a root, each in the scan's session", async () => {
    const d = deps(stone([REFERENCES, PATH]));

    await showReferenceScan(d, session, 'references', 9n, 'an Order');
    await showReferenceScan(d, session, 'rootPath', 9n, 'an Order');

    const shown = d.show.mock.calls.map(([chart, s]) => [chart.title, s]);
    expect(shown).toEqual([
      ['What points at an Order', session],
      ['Why an Order is alive', session],
    ]);
  });

  it('says nothing points at it, rather than opening an empty graph', async () => {
    const d = deps(stone(['ok\t3\nend\t0\n']));

    await showReferenceScan(d, session, 'references', 9n, 'an Order');

    expect(d.show).not.toHaveBeenCalled();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Nothing in the repository points at an Order.',
    );
  });

  it('says a number or nil has no references, without scanning', async () => {
    const execute = stone([REFERENCES]);

    await showReferenceScan(
      deps(execute, { isImmediate: () => true }),
      session,
      'references',
      3n,
      '3',
    );

    expect(execute).not.toHaveBeenCalled();
    expect(vi.mocked(vscode.window.showInformationMessage).mock.calls[0][0]).toContain(
      'nothing refers to it',
    );
  });

  it('stays quiet when the user cancels a long scan', async () => {
    const d = deps(vi.fn(() => Promise.reject(new NbCancelledError())));

    await showReferenceScan(d, session, 'references', 9n, 'an Order');

    expect(d.show).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it("says why when the stone can't scan", async () => {
    const d = deps(stone(['unavailable\nno repository']));

    await showReferenceScan(d, session, 'rootPath', 9n, 'an Order');

    expect(vi.mocked(vscode.window.showErrorMessage).mock.calls[0][0]).toContain('no repository');
  });
});

describe('scanning a session with uncommitted changes', () => {
  it('commits, then scans, when the user chooses Commit and Scan', async () => {
    const d = deps(stone(['needsCommit', REFERENCES]));
    chose(COMMIT_AND_SCAN);

    await showReferenceScan(d, session, 'references', 9n, 'an Order');

    expect(d.commit).toHaveBeenCalledWith(session);
    expect(d.abort).not.toHaveBeenCalled();
    expect(d.show).toHaveBeenCalledTimes(1);
  });

  it('aborts, then scans, when the user chooses Abort and Scan', async () => {
    const d = deps(stone(['needsCommit', PATH]));
    chose(ABORT_AND_SCAN);

    await showReferenceScan(d, session, 'rootPath', 9n, 'an Order');

    expect(d.abort).toHaveBeenCalledWith(session);
    expect(d.show).toHaveBeenCalledTimes(1);
  });

  it('asks in a modal, offering only Commit when the object itself is not committed yet', async () => {
    const d = deps(stone(['needsCommit'], false));
    chose(undefined);

    await showReferenceScan(d, session, 'references', 9n, 'an Order');

    const [, options, ...buttons] = vi.mocked(vscode.window.showWarningMessage).mock
      .calls[0] as unknown as [string, vscode.MessageOptions, ...string[]];
    expect(options.modal).toBe(true);
    expect(buttons).toEqual([COMMIT_AND_SCAN]);
  });

  it('scans nothing, and changes nothing, when the user cancels', async () => {
    const execute = stone(['needsCommit', REFERENCES]);
    const d = deps(execute);
    chose(undefined);

    await showReferenceScan(d, session, 'references', 9n, 'an Order');

    expect([d.commit, d.abort, d.show].map((f) => f.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('scans nothing more when the commit fails', async () => {
    const d = deps(stone(['needsCommit', REFERENCES]), {
      commit: vi.fn<(s: ActiveSession) => Promise<boolean>>(async () => false),
    });
    chose(COMMIT_AND_SCAN);

    await showReferenceScan(d, session, 'references', 9n, 'an Order');

    expect(d.show).not.toHaveBeenCalled();
  });
});
