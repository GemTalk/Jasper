// What a diagram is coloured by, read from a real stone: only it knows who sends what.
import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../../__tests__/useIntegrationTest';
import { testActiveSession } from '../../../__tests__/testActiveSession';
import { GciLibrary } from '../../../gciLibrary';
import * as q from '../../../browserQueries';
import { installMethodHistory } from '../../../methodHistory/methodHistoryServer';
import type { NbQueryExecutor } from '../../../queries/types';
import { readMethodMeasures, type MeasuredMethod } from '../methodMeasures';
import { classDiagramExecutor } from '../scanExecutor';

describe('the measures a diagram is coloured by (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  let read: NbQueryExecutor;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
    read = classDiagramExecutor(testActiveSession(gci, handle));
  });

  const session = () => testActiveSession(gci, handle);
  const method = (selector: string, isMeta = false): MeasuredMethod => ({
    className: 'JasperMeasureDemo',
    dictName: 'UserGlobals',
    isMeta,
    selector,
  });

  function demo(): void {
    q.compileClassDefinition(
      session(),
      "Object subclass: 'JasperMeasureDemo' instVarNames: #() classVars: #() " +
        'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
    );
    const compile = (source: string, meta = false) =>
      q.compileMethod(session(), 'JasperMeasureDemo', meta, 'demo', source, 0, 'UserGlobals');
    compile('jasperMeasureSent\n  ^1');
    compile('jasperMeasureCaller\n  ^self jasperMeasureSent + 1');
    compile(
      'jasperMeasureNeverSent: n\n  "Calls only itself"\n  ^n < 1 ifTrue: [0] ifFalse: [self jasperMeasureNeverSent: n - 1]',
    );
    compile('jasperMeasureMaker\n  ^self new', true);
    compile('jasperMeasureTotal\n  ^3');
    q.compileClassDefinition(
      session(),
      "Object subclass: 'JasperMeasureOther' instVarNames: #() classVars: #() " +
        'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
    );
    q.compileMethod(
      session(),
      'JasperMeasureOther',
      false,
      'demo',
      'jasperMeasureTotal\n  ^(Array with: JasperMeasureDemo new) inject: 0 into: [:s :d | s + d jasperMeasureTotal]',
      0,
      'UserGlobals',
    );
  }

  it('counts the senders of each method, and its lines, leaving out a method calling itself', async () => {
    demo();

    const measures = await readMethodMeasures(read, [
      method('jasperMeasureSent'),
      method('jasperMeasureNeverSent:'),
      method('jasperMeasureMaker', true),
    ]);

    expect(measures['JasperMeasureDemo>>jasperMeasureSent']).toMatchObject({
      senders: 1,
      lines: 2,
    });
    expect(measures['JasperMeasureDemo>>jasperMeasureNeverSent:']).toMatchObject({
      senders: 0,
      lines: 3,
    });
    expect(measures['JasperMeasureDemo class>>jasperMeasureMaker']).toMatchObject({ lines: 2 });
  });

  it('reads nothing for a method or class not in the stone, and still reads the rest', async () => {
    demo();

    const measures = await readMethodMeasures(read, [
      { ...method('jasperMeasureNothing') },
      { className: 'JasperNoSuchClass', dictName: '', isMeta: false, selector: 'foo' },
      method('jasperMeasureSent'),
    ]);

    expect(Object.keys(measures)).toEqual(['JasperMeasureDemo>>jasperMeasureSent']);
  });

  it('counts the version in use when the method history has none recorded', async () => {
    demo();
    installMethodHistory(session());

    const measures = await readMethodMeasures(read, [method('jasperMeasureCaller')]);

    expect(measures['JasperMeasureDemo>>jasperMeasureCaller'].versions).toBe(1);
  });

  it('counts each version a Jasper edit recorded, the one in use among them', async () => {
    demo();
    installMethodHistory(session());

    q.compileMethod(
      session(),
      'JasperMeasureDemo',
      false,
      'demo',
      'jasperMeasureCaller\n  ^self jasperMeasureSent + 2',
      0,
      'UserGlobals',
    );
    const measures = await readMethodMeasures(read, [method('jasperMeasureCaller')]);

    expect(measures['JasperMeasureDemo>>jasperMeasureCaller'].versions).toBe(2);
  });

  it('counts a method of another class that sends the same selector as a sender', async () => {
    demo();

    const measures = await readMethodMeasures(read, [
      method('jasperMeasureTotal'),
      { ...method('jasperMeasureTotal'), className: 'JasperMeasureOther' },
    ]);

    expect(measures['JasperMeasureDemo>>jasperMeasureTotal'].senders).toBe(1);
    expect(measures['JasperMeasureOther>>jasperMeasureTotal'].senders).toBe(0);
  });

  it('reads the measures of thousands of methods at once', async () => {
    demo();

    const measures = await readMethodMeasures(
      read,
      Array.from({ length: 3000 }, () => method('jasperMeasureSent')),
    );

    expect(measures['JasperMeasureDemo>>jasperMeasureSent']).toMatchObject({ senders: 1 });
  });
});
