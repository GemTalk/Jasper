/**
 * While a run holds the session, the queries GemStone Search makes on its own (as the user types, the
 * preview pane, folding in a compiled class) are refused without the busy notice: the results list says the session is busy
 * instead. A corpus load when Search opens still asks out loud, since nothing else would explain the
 * empty lists.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

// Whether a query is running inside `quietly`, recorded by every query the test session receives.
const quiet = vi.hoisted(() => ({ now: false, seen: [] as boolean[] }));

vi.mock('../../browserQueries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../browserQueries')>();
  const { GCI_ERR_OP_IN_PROGRESS } = await import('../../gciConstants.js');
  const { SESSION_BUSY_MESSAGE } = await import('../../gciLibraryError.js');
  const refused = (): never => {
    quiet.seen.push(quiet.now);
    throw new actual.BrowserQueryError(SESSION_BUSY_MESSAGE, GCI_ERR_OP_IN_PROGRESS);
  };
  return {
    ...actual,
    quietly: <T>(query: () => T): T => {
      const was = quiet.now;
      quiet.now = true;
      try {
        return query();
      } finally {
        quiet.now = was;
      }
    },
    defaultQueryExecutorUsing: () => refused,
    getMethodSource: refused,
    getClassDefinition: refused,
  };
});

import * as vscode from 'vscode';
import { OMNI_DEFAULTS } from '../omniConfig';
import { NEVER_CANCELLED, OmniResult } from '../omniTypes';
import { buildPreviewSource, buildProviders, showOmniError } from '../omniSearchCommand';
import { SESSION_BUSY_MESSAGE } from '../../gciLibraryError';
import type { ActiveSession } from '../../sessionManager';

const session = { id: 1 } as ActiveSession;

function providerFor(id: string) {
  const [provider] = buildProviders(session, [id]);
  return provider;
}

beforeEach(() => {
  quiet.seen = [];
  vi.mocked(vscode.window.showErrorMessage).mockClear();
});

describe('GemStone Search while a run holds the session', () => {
  it('searches method names quietly as the user types', () => {
    expect(() =>
      providerFor('methods').search('printStr', OMNI_DEFAULTS, NEVER_CANCELLED),
    ).toThrow();
    expect(quiet.seen).toEqual([true]);
  });

  it('looks up a pasted method reference quietly', () => {
    expect(() =>
      providerFor('methods').search('Object>>printString', OMNI_DEFAULTS, NEVER_CANCELLED),
    ).toThrow();
    expect(quiet.seen).toEqual([true]);
  });

  it("lists one class's methods quietly for a search inside that class", () => {
    expect(() =>
      providerFor('methods').search('Object>>pri', OMNI_DEFAULTS, NEVER_CANCELLED),
    ).toThrow();
    expect(quiet.seen.length).toBeGreaterThan(0);
    expect(quiet.seen.every(Boolean)).toBe(true);
  });

  it('searches method source quietly as the user types', () => {
    expect(() =>
      providerFor('source').search('printString', OMNI_DEFAULTS, NEVER_CANCELLED),
    ).toThrow();
    expect(quiet.seen).toEqual([true]);
  });

  it('searches literals quietly, and the refusal reaches the results list', () => {
    expect(() =>
      providerFor('literals').search('#printString', OMNI_DEFAULTS, NEVER_CANCELLED),
    ).toThrow();
    expect(() => providerFor('literals').search("'abc'", OMNI_DEFAULTS, NEVER_CANCELLED)).toThrow();
    expect(quiet.seen).toEqual([true, true]);
  });

  it('folds a compiled class into the class list quietly', () => {
    expect(() =>
      providerFor('classes').applyChange?.({ kind: 'class', className: 'Foo' }, NEVER_CANCELLED),
    ).toThrow();
    expect(quiet.seen).toEqual([true]);
  });

  it('reads the preview pane quietly as the user moves through the results', () => {
    const preview = buildPreviewSource(session);
    const method = {
      action: {
        kind: 'openMethod',
        className: 'Object',
        isMeta: false,
        selector: 'printString',
        environmentId: 0,
        dictIndex: 1,
        dictName: 'Globals',
      },
    } as unknown as OmniResult;
    const klass = {
      action: { kind: 'openClass', className: 'Object', dictIndex: 1 },
    } as unknown as OmniResult;

    expect(() => preview(method)).toThrow();
    expect(() => preview(klass)).toThrow();
    expect(quiet.seen).toEqual([true, true]);
  });

  it('loads the class list out loud when Search opens, so the empty list is explained', () => {
    expect(() => providerFor('classes').prime?.(NEVER_CANCELLED)).toThrow();
    expect(quiet.seen).toEqual([false]);
  });
});

describe("GemStone Search's error toast", () => {
  it('stays away for a busy session, which the results list already reports', () => {
    showOmniError(SESSION_BUSY_MESSAGE);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('stays away for a busy session even when the message has been wrapped', () => {
    showOmniError(`Search failed: ${SESSION_BUSY_MESSAGE}`);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('still shows any other failure', () => {
    showOmniError('The stone went away.');
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'GemStone Search: The stone went away.',
    );
  });
});
