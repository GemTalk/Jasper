import { describe, it, expect } from 'vitest';
import { useIntegrationTest } from '../../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../../gciLibrary';
import { objectLabel, OBJECT_LABEL_MAX_CHARS } from '../objectLabel';

describe('the label of an object bookmark, on a live stone', () => {
  let gci: GciLibrary;
  let session: unknown;
  const exec = (code: string): string => gci.executeAndFetchString(session, code);
  const execNb = (code: string): Promise<string> => Promise.resolve(exec(code));

  useIntegrationTest((c) => {
    gci = c.gciLibrary;
    session = c.session;
  });

  function oopOf(expression: string): bigint {
    return BigInt(
      exec(
        `| o | o := ${expression}. UserGlobals at: #JasperBookmarkLabelObj put: o. o asOop printString`,
      ),
    );
  }

  it('is the printString of the object at that OOP', async () => {
    const oop = oopOf('Array with: 3 with: 4');

    expect(await objectLabel(execNb, oop)).toBe('anArray( 3, 4)');
  });

  it('cuts a long print at the limit', async () => {
    const oop = oopOf(`(String new: ${OBJECT_LABEL_MAX_CHARS * 3}) atAllPut: $x; yourself`);

    const label = await objectLabel(execNb, oop);

    expect(label.endsWith('…')).toBe(true);
    expect(label).toHaveLength(OBJECT_LABEL_MAX_CHARS + 1);
  });
});
