import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => ({
  window: { createOutputChannel: () => ({ appendLine: () => {} }) },
}));

vi.mock('../../browserQueries', () => ({
  executeFetchString: vi.fn(),
}));

vi.mock('../../wslBridge', () => ({
  wslDriveRoot: () => '/mnt/',
  needsWsl: vi.fn(() => false),
}));

// The payload directory below doesn't exist; the fingerprint is covered by
// pluginFingerprint.test.ts against real files.
vi.mock('../../serverPlugin/pluginFingerprint', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../serverPlugin/pluginFingerprint')>()),
  receiptFor: vi.fn(() => ({ digest: 'feedface', installedBy: '1.17.0' })),
}));

import { executeFetchString } from '../../browserQueries';
import { needsWsl } from '../../wslBridge';
import { receiptFor } from '../../serverPlugin/pluginFingerprint';
import {
  installEnhancedInspectorSupport,
  isEnhancedInspectorInstalled,
  supportsEnhancedInspector,
  ENHANCED_INSPECTOR_FILES,
  ENHANCED_INSPECTOR_FILE_IN_CLASS,
  ENHANCED_INSPECTOR_MIN_VERSION,
} from '../enhancedInspectorInstall';
import { fakeActiveSession } from '../../__tests__/fakeActiveSession';

const executeFetchStringMock = executeFetchString as ReturnType<typeof vi.fn>;

const PAYLOAD_DIR = '/payload/enhancedInspector';

const FILE_IN = `${ENHANCED_INSPECTOR_FILE_IN_CLASS} fromPath`;
const isFileIn = (code: string): boolean => code.includes(FILE_IN);
// The three symbol-list snippets, told apart by what only each one does.
const isPrepareDictionary = (code: string): boolean =>
  code.includes('GsEnhancedInspector') && code.includes('AllUsers do:');
const isPrepareFileIn = (code: string): boolean => code.includes('GsFileIn subclass:');
const isRestoreOrder = (code: string): boolean =>
  code.includes('insertDictionary: dict at: prof symbolList size + 1') && !isPrepareFileIn(code);

// Default: gem can read everything, every file-in succeeds, verification passes.
function happyPath(_s: unknown, code: string): string {
  if (code.includes('existsOnServer')) return 'true';
  if (code.includes('gtViewsInCurrentContext')) return 'true';
  if (isFileIn(code)) return 'ok';
  if (isRestoreOrder(code)) return '';
  return 'nil';
}

function createMockSession() {
  const commit = vi.fn(() => ({ success: true, err: { number: 0, message: '' } }));
  const abort = vi.fn(() => ({ success: true, err: { number: 0 } }));
  const session = fakeActiveSession({
    id: 1,
    handle: {},
    gci: { GciTsCommit: commit, GciTsAbort: abort },
  });
  return { session, commit, abort };
}

function filedInFileFrom(code: string): string | undefined {
  if (!isFileIn(code)) return undefined;
  return ENHANCED_INSPECTOR_FILES.find((f) => code.includes(f));
}

describe('supportsEnhancedInspector', () => {
  it('accepts the supported minimum version', () => {
    expect(supportsEnhancedInspector(ENHANCED_INSPECTOR_MIN_VERSION)).toBe(true);
  });

  it.each(['3.6.2', '3.7.0', '3.7.2', '3.7.4', '3.7'])(
    'rejects %s (below the supported minimum)',
    (version) => {
      expect(supportsEnhancedInspector(version)).toBe(false);
    },
  );

  it('accepts later patch releases via semantic comparison', () => {
    expect(supportsEnhancedInspector('3.7.6')).toBe(true);
    expect(supportsEnhancedInspector('3.7.10')).toBe(true);
  });

  it('accepts a later major release', () => {
    expect(supportsEnhancedInspector('4.0.0')).toBe(true);
  });

  it('accepts a short major.minor future version like "4.0"', () => {
    expect(supportsEnhancedInspector('4.0')).toBe(true);
  });

  it('accepts a short future version that carries a build suffix', () => {
    expect(supportsEnhancedInspector('4.0 build 64bit')).toBe(true);
  });

  it('accepts a raw GciTsVersion string with a trailing build suffix', () => {
    expect(supportsEnhancedInspector('3.7.5 build 64bit')).toBe(true);
    expect(supportsEnhancedInspector('3.7.5, gss64')).toBe(true);
  });

  it('honors the gate on a version with a trailing suffix that is below the minimum', () => {
    expect(supportsEnhancedInspector('3.7.2 build 64bit')).toBe(false);
  });

  it('rejects a missing or unparseable version rather than throwing', () => {
    expect(supportsEnhancedInspector(undefined)).toBe(false);
    expect(supportsEnhancedInspector('')).toBe(false);
    expect(supportsEnhancedInspector('not-a-version')).toBe(false);
  });
});

describe('installEnhancedInspectorSupport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeFetchStringMock.mockImplementation(happyPath);
  });

  it('files in every payload file server-side, commits once, and verifies', async () => {
    const { session, commit } = createMockSession();

    const result = await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(true);
    expect(result.committed).toBe(true);
    expect(result.verified).toBe(true);
    expect(result.filedIn).toEqual([...ENHANCED_INSPECTOR_FILES]);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  // In the same transaction as the file-ins, so it is committed with them, or
  // rolled back with them.
  it('stores the receipt after the last file-in and before the commit', async () => {
    const { session, commit } = createMockSession();
    const events: string[] = [];
    let receiptCode = '';
    executeFetchStringMock.mockImplementation((s: unknown, code: string) => {
      if (isFileIn(code)) events.push('file-in');
      if (code.includes('#GsEnhancedInspectorDigest')) {
        receiptCode = code;
        events.push('receipt');
      }
      return happyPath(s, code);
    });
    commit.mockImplementation(() => {
      events.push('commit');
      return { success: true, err: { number: 0, message: '' } };
    });

    await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(events.slice(-3)).toEqual(['file-in', 'receipt', 'commit']);
    expect(receiptCode).toContain("at: #GsEnhancedInspectorDigest put: 'feedface'");
    expect(receiptCode).toContain("at: #GsEnhancedInspectorInstalledBy put: '1.17.0'");
  });

  it('commits nothing when the receipt cannot be stored', async () => {
    const { session, commit, abort } = createMockSession();
    executeFetchStringMock.mockImplementation((s: unknown, code: string) => {
      if (code.includes('#GsEnhancedInspectorDigest')) throw new Error('session dropped');
      return happyPath(s, code);
    });

    const result = await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(false);
    expect(commit).not.toHaveBeenCalled();
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('fails without touching the stone when the payload cannot be fingerprinted', async () => {
    vi.mocked(receiptFor).mockImplementationOnce(() => {
      throw new Error('EACCES');
    });
    const { session, commit } = createMockSession();

    const result = await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(false);
    expect(result.message).toContain('EACCES');
    expect(executeFetchStringMock.mock.calls.some(([, code]) => isFileIn(String(code)))).toBe(
      false,
    );
    expect(commit).not.toHaveBeenCalled();
  });

  it('creates and shares the dedicated GsEnhancedInspector dictionary before filing in any payload', async () => {
    const { session } = createMockSession();
    const events: string[] = [];
    executeFetchStringMock.mockImplementation((s, code: string) => {
      if (isPrepareDictionary(code)) events.push('prepare');
      if (isFileIn(code)) events.push('file-in');
      return happyPath(s, code);
    });

    await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(events[0]).toBe('prepare');
    expect(events.filter((e) => e === 'prepare')).toHaveLength(1);
    expect(events).toContain('file-in');
  });

  it('migrates a legacy Published-placed install by sweeping its GToolkit classes while preparing', async () => {
    const { session } = createMockSession();

    await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    const prepareCode = String(
      executeFetchStringMock.mock.calls.find((c) => isPrepareDictionary(String(c[1])))?.[1],
    );
    // Assert the SHAPE of the migration, not its exact wording: it looks at Published, it is
    // GATED on a legacy marker actually being bound there (so a stone that never carried the old
    // placement is never swept), and it removes rather than merely reads.
    expect(prepareCode).toContain('#Published');
    expect(prepareCode).toContain('includesKey: #GtRemotePhlowViewedObject');
    expect(prepareCode).toMatch(/beginsWith: 'GToolkit/);
    expect(prepareCode).toContain('removeKey:');
  });

  // The gate is the point of the change: the sweep must be reachable ONLY behind the
  // legacy-marker check, never as an unconditional statement.
  it('runs the Published sweep only when a legacy install is detected', async () => {
    const { session } = createMockSession();

    await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    const prepareCode = String(
      executeFetchStringMock.mock.calls.find((c) => isPrepareDictionary(String(c[1])))?.[1],
    );
    const gateAt = prepareCode.indexOf('includesKey: #GtRemotePhlowViewedObject');
    const sweepAt = prepareCode.indexOf('removeKey:');
    expect(gateAt).toBeGreaterThan(-1);
    expect(sweepAt).toBeGreaterThan(gateAt);
  });

  it('aborts without committing when the dictionary cannot be prepared', async () => {
    const { session, commit, abort } = createMockSession();
    executeFetchStringMock.mockImplementation((s, code: string) => {
      if (isPrepareDictionary(code)) {
        throw new Error('insertDictionary failed');
      }
      return happyPath(s, code);
    });

    const result = await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(false);
    expect(result.message).toContain('GsEnhancedInspector');
    expect(commit).not.toHaveBeenCalled();
    expect(abort).toHaveBeenCalledTimes(1);
  });

  // A rowan3 extent binds 230 of the payload's class names in Globals, so the
  // dictionary must lead the symbol list while the payload's bareword directives
  // resolve, and must be back at the end before anything is committed.
  it('files in through the file-in class with the dictionary first, then restores the order before committing', async () => {
    const { session, commit } = createMockSession();
    const events: string[] = [];
    executeFetchStringMock.mockImplementation((s, code: string) => {
      if (isPrepareDictionary(code)) events.push('prepare-dictionary');
      else if (isPrepareFileIn(code)) events.push('prepare-file-in');
      else if (isRestoreOrder(code)) events.push('restore-order');
      else if (isFileIn(code)) events.push('file-in');
      return happyPath(s, code);
    });
    commit.mockImplementation(() => {
      events.push('commit');
      return { success: true, err: { number: 0, message: '' } };
    });

    await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(events).toEqual([
      'prepare-dictionary',
      'prepare-file-in',
      ...ENHANCED_INSPECTOR_FILES.map(() => 'file-in'),
      'restore-order',
      'commit',
    ]);
    const prepare = String(
      executeFetchStringMock.mock.calls.find((c) => isPrepareFileIn(String(c[1])))?.[1],
    );
    expect(prepare).toContain(`subclass: '${ENHANCED_INSPECTOR_FILE_IN_CLASS}'`);
    expect(prepare).toContain('insertDictionary: dict at: 1');
  });

  // Which methods the compile rule keeps is asserted against a live stone in
  // enhancedInspectorInstall.integration.test.ts; here, only how the list reaches the result.
  it('reports the kept stone methods whose source differs from the payload', async () => {
    const { session } = createMockSession();
    executeFetchStringMock.mockImplementation((s, code: string) =>
      isRestoreOrder(code) ? 'Object>>stonOn:\nDate class>>fromSton:\n' : happyPath(s, code),
    );

    const result = await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(true);
    expect(result.keptDifferent).toEqual(['Object>>stonOn:', 'Date class>>fromSton:']);
    expect(result.message).toContain('2 method(s)');
    expect(result.message).toContain('Object>>stonOn:, Date class>>fromSton:');
  });

  it('says nothing about kept methods when none differ', async () => {
    const { session } = createMockSession();

    const result = await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(result.keptDifferent).toEqual([]);
    expect(result.message).toBe('Enhanced inspector support installed and verified.');
  });

  it('aborts without committing when the file-in class cannot be prepared', async () => {
    const { session, commit, abort } = createMockSession();
    executeFetchStringMock.mockImplementation((s, code: string) => {
      if (isPrepareFileIn(code)) throw new Error('could not compile');
      return happyPath(s, code);
    });

    const result = await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(false);
    expect(result.filedIn).toEqual([]);
    expect(result.message).toContain('could not compile');
    expect(executeFetchStringMock.mock.calls.some((c) => isFileIn(String(c[1])))).toBe(false);
    expect(commit).not.toHaveBeenCalled();
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('aborts without committing when the symbol list order cannot be restored', async () => {
    const { session, commit, abort } = createMockSession();
    executeFetchStringMock.mockImplementation((s, code: string) => {
      if (isRestoreOrder(code)) throw new Error('removeDictionaryAt failed');
      return happyPath(s, code);
    });

    const result = await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(false);
    expect(result.committed).toBe(false);
    expect(result.message).toContain('removeDictionaryAt failed');
    expect(commit).not.toHaveBeenCalled();
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('translates a Windows-style payload path to its WSL mount before it reaches the gem', async () => {
    vi.mocked(needsWsl).mockReturnValueOnce(true);
    const { session } = createMockSession();

    await installEnhancedInspectorSupport(
      session,
      'D:\\a\\Jasper\\Jasper\\resources\\enhancedInspector',
    );

    const fileInCode = String(
      executeFetchStringMock.mock.calls.find((c) => isFileIn(String(c[1])))?.[1],
    );
    expect(fileInCode).toContain('/mnt/d/a/Jasper/Jasper/resources/enhancedInspector');
    expect(fileInCode).not.toContain('D:\\');
  });

  it('files the payload in the loader dependency order', async () => {
    const { session } = createMockSession();
    const order: string[] = [];
    executeFetchStringMock.mockImplementation((s, code: string) => {
      const f = filedInFileFrom(code);
      if (f) order.push(f);
      return happyPath(s, code);
    });

    await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(order).toEqual([...ENHANCED_INSPECTOR_FILES]);
  });

  it('files each file in with a single server-side file-in call', async () => {
    const { session } = createMockSession();

    await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    const fileInCalls = executeFetchStringMock.mock.calls.filter((c) => isFileIn(String(c[1])));
    expect(fileInCalls).toHaveLength(ENHANCED_INSPECTOR_FILES.length);
  });

  // Regression: the payload contains UTF-8 (GtWireEncodingExamples test data),
  // and a plain #serverText file-in raises error 2710 ("File contains code
  // points > 127, and utf8 not specified") on stones in Unicode comparison
  // mode. Every file-in must use the #serverUtf8File type.
  it('files every file in as #serverUtf8File so UTF-8 payload bytes survive Unicode-mode stones', async () => {
    const { session } = createMockSession();

    await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    const fileInCalls = executeFetchStringMock.mock.calls.map((c) => String(c[1])).filter(isFileIn);
    expect(fileInCalls).toHaveLength(ENHANCED_INSPECTOR_FILES.length);
    for (const code of fileInCalls) {
      expect(code).toContain('on: #serverUtf8File to: nil');
    }
  });

  it('fails clearly without committing when the gem cannot read the payload', async () => {
    const { session, commit, abort } = createMockSession();
    executeFetchStringMock.mockImplementation((s, code: string) => {
      if (code.includes('existsOnServer')) return 'false';
      return happyPath(s, code);
    });

    const result = await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(false);
    expect(result.message).toContain('cannot read');
    expect(commit).not.toHaveBeenCalled();
    expect(abort).not.toHaveBeenCalled();
  });

  it('stops at the first failing file, aborts, and commits nothing', async () => {
    const { session, commit, abort } = createMockSession();
    const failing = ENHANCED_INSPECTOR_FILES[1];
    executeFetchStringMock.mockImplementation((s, code: string) => {
      if (isFileIn(code) && code.includes(failing)) {
        throw new Error('compile failed');
      }
      return happyPath(s, code);
    });

    const result = await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(false);
    expect(result.failedFile).toBe(failing);
    expect(result.filedIn).toEqual([ENHANCED_INSPECTOR_FILES[0]]);
    expect(commit).not.toHaveBeenCalled();
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('reports failure and aborts when the commit is refused', async () => {
    const { session, commit, abort } = createMockSession();
    commit.mockReturnValue({
      success: false,
      err: { number: 4007, message: 'commit disallowed' },
    });

    const result = await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(false);
    expect(result.committed).toBe(false);
    expect(result.message).toContain('commit disallowed');
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('flags an incomplete install when verification fails after commit', async () => {
    const { session } = createMockSession();
    executeFetchStringMock.mockImplementation((s, code: string) => {
      if (code.includes('gtViewsInCurrentContext')) return 'false';
      return happyPath(s, code);
    });

    const result = await installEnhancedInspectorSupport(session, PAYLOAD_DIR);

    expect(result.committed).toBe(true);
    expect(result.verified).toBe(false);
    expect(result.success).toBe(false);
  });

  it('reports incremental progress as it works', async () => {
    const { session } = createMockSession();
    const steps: string[] = [];

    await installEnhancedInspectorSupport(session, PAYLOAD_DIR, (message) => steps.push(message));

    expect(steps.some((m) => m.includes('Announcements.gs'))).toBe(true);
    expect(steps.some((m) => m.toLowerCase().includes('committing'))).toBe(true);
  });
});

describe('isEnhancedInspectorInstalled', () => {
  beforeEach(() => vi.clearAllMocks());

  it('is true when both the marker class and the Object extension are present', () => {
    const { session } = createMockSession();
    executeFetchStringMock.mockReturnValue('true');

    expect(isEnhancedInspectorInstalled(session)).toBe(true);
  });

  it('is false when the probe reports the support is absent', () => {
    const { session } = createMockSession();
    executeFetchStringMock.mockReturnValue('false');

    expect(isEnhancedInspectorInstalled(session)).toBe(false);
  });

  it('is false when the probe itself raises', () => {
    const { session } = createMockSession();
    executeFetchStringMock.mockImplementation(() => {
      throw new Error('session busy');
    });

    expect(isEnhancedInspectorInstalled(session)).toBe(false);
  });
});
