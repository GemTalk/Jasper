import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../browserQueries', () => ({
  executeFetchString: vi.fn(),
  executeFetchStringNb: vi.fn(),
  checkRefactoringSupportAvailable: vi.fn(),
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

import { ActiveSession } from '../../sessionManager';
import {
  executeFetchString,
  executeFetchStringNb,
  checkRefactoringSupportAvailable,
} from '../../browserQueries';
import { needsWsl } from '../../wslBridge';
import { receiptFor } from '../../serverPlugin/pluginFingerprint';
import {
  installRefactoringSupport,
  isRefactoringSupportInstalled,
  supportsServerUtf8FileIn,
  REFACTORING_LOADER_FILE,
  REFACTORING_PAYLOAD_FILES,
} from '../refactoringInstall';
import { fakeActiveSession } from '../../__tests__/fakeActiveSession';

const executeFetchStringMock = vi.mocked(executeFetchString);
const executeFetchStringNbMock = vi.mocked(executeFetchStringNb);
const checkAvailableMock = vi.mocked(checkRefactoringSupportAvailable);

// The install's two long round trips — filing in the loader, then running it —
// go through the NON-blocking helper. The synchronous one would freeze the
// extension host for the whole load, which is what made a rowan3 login look like
// two independent hangs (the install AND the class sync) with one cause. The
// short gem-can-read probe stays synchronous.
//
// The two take their Smalltalk in different argument positions —
// `executeFetchString(session, code)` vs `executeFetchStringNb(session, label,
// code)` — so read the traffic through these rather than indexing `mock.calls`.
function allCodes(): string[] {
  return [
    ...executeFetchStringMock.mock.calls.map((c) => String(c[1])),
    ...executeFetchStringNbMock.mock.calls.map((c) => String(c[2])),
  ];
}

function findCode(match: (code: string) => boolean): string {
  return String(allCodes().find(match));
}

const PAYLOAD_DIR = '/payload/refactoring';

const OK_REPORT =
  '[GsRefactoring] --- install report ---\n' +
  '[GsRefactoring]   [ ok ] Classes present -- 60 classes\n' +
  '[GsRefactoring] SUCCESS -- all completeness checks passed.\n';

// Default: gem can read everything, the loader file-in succeeds, the loader run
// reports success ("OK" verdict line + a report).
function happyPath(_s: unknown, code: string): string {
  if (code.includes('existsOnServer')) return 'true';
  if (code.includes('loadFromServerDir')) return `OK\n${OK_REPORT}`;
  if (code.includes('GsFileIn')) return 'ok';
  return 'nil';
}

function createMockSession(stoneVersion = '3.7.5'): {
  session: ActiveSession;
  abort: ReturnType<typeof vi.fn>;
} {
  const abort = vi.fn(() => ({ success: true, err: { number: 0 } }));
  const session = fakeActiveSession({
    id: 1,
    handle: {},
    stoneVersion,
    gci: { GciTsAbort: abort },
  });
  return { session, abort };
}

describe('supportsServerUtf8FileIn', () => {
  it.each(['3.7.0', '3.7.5', '3.7.5 build 64bit', '3.8.0', '4.0'])(
    'uses the UTF-8 file-in signature on %s (3.7 or later)',
    (version) => {
      expect(supportsServerUtf8FileIn(version)).toBe(true);
    },
  );

  it.each(['3.6.2', '3.6.4', '3.6.2 build 64bit'])(
    'falls back to the plain server-path signature on %s (before 3.7)',
    (version) => {
      expect(supportsServerUtf8FileIn(version)).toBe(false);
    },
  );

  it('falls back to the older signature when the version is missing or unparseable', () => {
    expect(supportsServerUtf8FileIn(undefined)).toBe(false);
    expect(supportsServerUtf8FileIn('not-a-version')).toBe(false);
  });
});

describe('installRefactoringSupport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeFetchStringMock.mockImplementation(happyPath);
    // Tests configure behaviour on the synchronous mock; route the non-blocking
    // one through it so one responder covers both.
    // Call the synchronous mock's IMPLEMENTATION rather than the mock itself, so
    // routing here does not also record a call on it — `allCodes()` would
    // otherwise see every non-blocking round trip twice.
    executeFetchStringNbMock.mockImplementation((s: unknown, _label: string, code: string) => {
      // Looked up per call, not captured here: tests replace the synchronous
      // implementation after this hook runs, and the bridge has to follow.
      const respond = executeFetchStringMock.getMockImplementation() as (
        s: unknown,
        code: string,
      ) => string;
      return Promise.resolve(respond(s, code));
    });
  });

  it('files in the loader, runs it, and reports success without committing on the client', async () => {
    const { session, abort } = createMockSession();

    const result = await installRefactoringSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(true);
    expect(result.report).toContain('SUCCESS');
    expect(abort).not.toHaveBeenCalled();
  });

  it('files in the loader before driving it', async () => {
    const { session } = createMockSession();
    const order: string[] = [];
    executeFetchStringMock.mockImplementation((s, code: string) => {
      if (code.includes('GsFileIn')) order.push('file-in');
      if (code.includes('loadFromServerDir')) order.push('run');
      return happyPath(s, code);
    });

    await installRefactoringSupport(session, PAYLOAD_DIR);

    expect(order).toEqual(['file-in', 'run']);
  });

  // A rowan3 login looked like two unrelated hangs — the install AND the class
  // sync — because the synchronous GCI call blocked the extension host for the
  // whole load. Both of the install's long round trips must be non-blocking.
  it('makes both long round trips through the non-blocking helper', async () => {
    const { session } = createMockSession();

    await installRefactoringSupport(session, PAYLOAD_DIR);

    const nbCodes = executeFetchStringNbMock.mock.calls.map((c) => String(c[2]));
    expect(nbCodes.some((c) => c.includes('GsFileIn'))).toBe(true);
    expect(nbCodes.some((c) => c.includes('loadFromServerDir'))).toBe(true);
    // The synchronous helper is left for the short gem-can-read probe only.
    const syncCodes = executeFetchStringMock.mock.calls.map((c) => String(c[1]));
    expect(syncCodes.some((c) => c.includes('loadFromServerDir'))).toBe(false);
  });

  it('drives the shared server-side loader rather than filing payloads one by one', async () => {
    const { session } = createMockSession();

    await installRefactoringSupport(session, PAYLOAD_DIR);

    const runCalls = allCodes().filter((code) => code.includes('loadFromServerDir'));
    expect(runCalls).toHaveLength(1);
  });

  // The loader stores it in its own transaction, so a failed load (which
  // aborts) leaves the previous engine's receipt beside the previous engine.
  it('hands the loader the receipt before it loads', async () => {
    const { session } = createMockSession();

    await installRefactoringSupport(session, PAYLOAD_DIR);

    const run = findCode((code) => code.includes('loadFromServerDir'));
    const receiptAt = run.indexOf("receiptDigest: 'feedface' installedBy: '1.17.0'");
    expect(receiptAt).toBeGreaterThan(-1);
    expect(receiptAt).toBeLessThan(run.indexOf('loadFromServerDir'));
  });

  it('fails without touching the stone when the payload cannot be fingerprinted', async () => {
    vi.mocked(receiptFor).mockImplementationOnce(() => {
      throw new Error('EACCES');
    });
    const { session } = createMockSession();

    const result = await installRefactoringSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(false);
    expect(result.message).toContain('EACCES');
    expect(allCodes().some((code) => code.includes('GsFileIn'))).toBe(false);
  });

  it('files in the loader with the UTF-8 signature on a 3.7+ stone', async () => {
    const { session } = createMockSession('3.7.5');

    await installRefactoringSupport(session, PAYLOAD_DIR);

    const fileInCode = String(findCode((code) => code.includes('GsFileIn')));
    expect(fileInCode).toContain('on: #serverUtf8File to: nil');
    expect(fileInCode).toContain(REFACTORING_LOADER_FILE);
  });

  it('files in the loader with the plain server-path signature on a pre-3.7 stone', async () => {
    const { session } = createMockSession('3.6.2');

    await installRefactoringSupport(session, PAYLOAD_DIR);

    const fileInCode = String(findCode((code) => code.includes('GsFileIn')));
    expect(fileInCode).toContain('fromServerPath:');
    expect(fileInCode).not.toContain('serverUtf8File');
  });

  it('fails clearly without running the loader when the gem cannot read the payload', async () => {
    const { session } = createMockSession();
    executeFetchStringMock.mockImplementation((s, code: string) => {
      if (code.includes('existsOnServer')) return 'false';
      return happyPath(s, code);
    });

    const result = await installRefactoringSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(false);
    expect(result.message).toContain('cannot read');
    const ranLoader = allCodes().some((code) => code.includes('loadFromServerDir'));
    expect(ranLoader).toBe(false);
  });

  it('translates a Windows-style payload path to its WSL mount before it reaches the gem', async () => {
    vi.mocked(needsWsl).mockReturnValueOnce(true);
    const { session } = createMockSession();

    await installRefactoringSupport(session, 'D:\\a\\Jasper\\Jasper\\resources\\refactoring');

    const loaderCode = String(findCode((code) => code.includes('loadFromServerDir')));
    expect(loaderCode).toContain('/mnt/d/a/Jasper/Jasper/resources/refactoring');
    expect(loaderCode).not.toContain('D:\\');

    const fileInCode = String(findCode((code) => code.includes('GsFileIn')));
    expect(fileInCode).toContain(
      '/mnt/d/a/Jasper/Jasper/resources/refactoring/refactoring-loader.gs',
    );
    expect(fileInCode).not.toContain('D:\\');
  });

  it('rolls back and reports failure when the loader file-in raises', async () => {
    const { session, abort } = createMockSession();
    executeFetchStringMock.mockImplementation((s, code: string) => {
      if (code.includes('GsFileIn')) throw new Error('compile failed');
      return happyPath(s, code);
    });

    const result = await installRefactoringSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(false);
    expect(result.message).toContain('loader');
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('rolls back and reports failure when the loader cannot even run', async () => {
    const { session, abort } = createMockSession();
    executeFetchStringMock.mockImplementation((s, code: string) => {
      if (code.includes('loadFromServerDir')) throw new Error('session dropped');
      return happyPath(s, code);
    });

    const result = await installRefactoringSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(false);
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('reports an incomplete install and keeps the report when the loader verdict is FAIL', async () => {
    const { session, abort } = createMockSession();
    const failReport =
      '[GsRefactoring]   [FAIL] Classes present -- missing: RBParser\n' +
      '[GsRefactoring] INCOMPLETE -- one or more checks failed (see above).\n';
    executeFetchStringMock.mockImplementation((s, code: string) => {
      if (code.includes('loadFromServerDir')) return `FAIL\n${failReport}`;
      return happyPath(s, code);
    });

    const result = await installRefactoringSupport(session, PAYLOAD_DIR);

    expect(result.success).toBe(false);
    expect(result.report).toContain('INCOMPLETE');
    // The loader aborts its own transaction on failure; the client does not
    // double-abort a run that returned a verdict.
    expect(abort).not.toHaveBeenCalled();
  });

  it('reports incremental progress as it works', async () => {
    const { session } = createMockSession();
    const steps: string[] = [];

    await installRefactoringSupport(session, PAYLOAD_DIR, (message) => steps.push(message));

    expect(steps.some((m) => m.toLowerCase().includes('loader'))).toBe(true);
    expect(steps.some((m) => m.toLowerCase().includes('verifying'))).toBe(true);
  });

  it('checks that the gem can read every payload file, not just the loader', async () => {
    const { session } = createMockSession();
    const checked: string[] = [];
    executeFetchStringMock.mockImplementation((s, code: string) => {
      if (code.includes('existsOnServer')) {
        const f = REFACTORING_PAYLOAD_FILES.find((name) => code.includes(name));
        if (f) checked.push(f);
      }
      return happyPath(s, code);
    });

    await installRefactoringSupport(session, PAYLOAD_DIR);

    expect(new Set(checked)).toEqual(new Set(REFACTORING_PAYLOAD_FILES));
  });
});

describe('isRefactoringSupportInstalled', () => {
  beforeEach(() => vi.clearAllMocks());

  it('delegates to the refactoring-support probe', () => {
    const { session } = createMockSession();
    checkAvailableMock.mockReturnValue(true);

    expect(isRefactoringSupportInstalled(session)).toBe(true);
    expect(checkAvailableMock).toHaveBeenCalledWith(session);
  });

  it('is false when the probe reports the engine is absent', () => {
    const { session } = createMockSession();
    checkAvailableMock.mockReturnValue(false);

    expect(isRefactoringSupportInstalled(session)).toBe(false);
  });
});
