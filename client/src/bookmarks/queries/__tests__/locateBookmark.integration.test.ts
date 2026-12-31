// Finds bookmarked classes and methods by name on a live stone. The harness aborts after each
// test, so the classes and dictionary made here never outlast it.

import { describe, it, expect } from 'vitest';
import { useIntegrationTest } from '../../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../../gciLibrary';
import { locateBookmark } from '../locateBookmark';

const DICT = 'JasperBookmarkDict';
const CLASS = 'JasperBookmarkAccount';

describe('finding a bookmark on a live stone', () => {
  let gci: GciLibrary;
  let session: unknown;
  const exec = (code: string): string => gci.executeAndFetchString(session, code);
  const execNb = (code: string): Promise<string> => Promise.resolve(exec(code));

  useIntegrationTest((c) => {
    gci = c.gciLibrary;
    session = c.session;
  });

  function install(): void {
    exec(`| sl dict cls |
sl := System myUserProfile symbolList.
dict := SymbolDictionary new.
dict name: #${DICT}.
sl addLast: dict.
cls := Object subclass: '${CLASS}' instVarNames: #() classVars: #() classInstVars: #()
  poolDictionaries: #() inDictionary: dict options: #().
cls compileMethod: 'deposit: n ^ n' dictionaries: sl category: 'accounting' environmentId: 0.
cls class compileMethod: 'opened ^ self new' dictionaries: sl category: 'instance creation'
  environmentId: 0.
'ok'`);
  }

  function dictIndex(): number {
    return Number(
      exec(`(System myUserProfile symbolList indexOf: (System myUserProfile symbolList
  objectNamed: #${DICT})) printString`),
    );
  }

  it('finds an instance-side method in its dictionary, with its category', async () => {
    install();

    const where = await locateBookmark(execNb, {
      kind: 'method',
      dictionary: DICT,
      className: CLASS,
      isMeta: false,
      selector: 'deposit:',
    });

    expect(where).toEqual({
      found: true,
      dictIndex: dictIndex(),
      dictName: DICT,
      category: 'accounting',
    });
  });

  it('finds a class-side method apart from an instance-side one of another name', async () => {
    install();

    const where = await locateBookmark(execNb, {
      kind: 'method',
      dictionary: DICT,
      className: CLASS,
      isMeta: true,
      selector: 'opened',
    });

    expect(where).toMatchObject({ found: true, category: 'instance creation' });
  });

  it('finds the class through the symbol list when its saved dictionary is not there', async () => {
    install();

    const where = await locateBookmark(execNb, {
      kind: 'class',
      dictionary: 'NoSuchJasperDictionary',
      className: CLASS,
    });

    expect(where).toEqual({ found: true, dictIndex: dictIndex(), dictName: DICT, category: '' });
  });

  it('says the method is missing when the class has no such selector on that side', async () => {
    install();

    const where = await locateBookmark(execNb, {
      kind: 'method',
      dictionary: DICT,
      className: CLASS,
      isMeta: true,
      selector: 'deposit:',
    });

    expect(where).toEqual({ found: false, missing: 'method' });
  });

  it('says the class is missing when no dictionary holds it', async () => {
    const where = await locateBookmark(execNb, {
      kind: 'method',
      dictionary: DICT,
      className: 'JasperNoSuchBookmarkClass',
      isMeta: false,
      selector: 'size',
    });

    expect(where).toEqual({ found: false, missing: 'class' });
  });

  it('says the class is missing when the name is bound to something that is not a class', async () => {
    exec(`UserGlobals at: #JasperBookmarkNotAClass put: 42. 'ok'`);

    const where = await locateBookmark(execNb, {
      kind: 'class',
      dictionary: 'UserGlobals',
      className: 'JasperBookmarkNotAClass',
    });

    expect(where).toEqual({ found: false, missing: 'class' });
  });
});
