import { describe, it, expect, vi, onTestFinished } from 'vitest';
vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import { useIntegrationTest } from './useIntegrationTest';
import { GciLibrary } from '../gciLibrary';
import { testActiveSession } from './testActiveSession';
import * as q from '../browserQueries';
import { registerMcpTools } from '../mcpTools';
import type { ActiveSession } from '../sessionManager';

type Reply = { content: Array<{ type: string; text: string }>; isError?: boolean };
type Handler = (args: Record<string, unknown>) => Promise<Reply>;

/**
 * The MCP `search_method_source` tool against a live stone: an agent's search runs without
 * blocking VS Code, and waits out a user's run already going rather than being refused.
 * Each test uses its own transient session, with a fixture class compiled there and never committed.
 */
describe("an agent's MCP search of method source (integration)", () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest(
    (testContext) => {
      gci = testContext.gciLibrary;
      handle = testContext.session;
    },
    { sessions: 2 },
  );

  const MARK = 'mcpSourceSearchMark';

  function fixtureSession(): ActiveSession {
    const from = testActiveSession(gci, handle);
    const { session: transient, err } = from.transientLogin(from.login);
    if (!transient) throw new Error(`Transient login failed: ${err.message}`);
    onTestFinished(() => {
      transient.logout();
    });
    q.executeFetchString(
      transient,
      `| cls lf |
lf := String with: Character lf.
cls := Object subclass: 'JasperMcpSourceSearchFixture' instVarNames: #() classVars: #()
  classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals.
cls compileMethod: 'alpha', lf, '  ^#${MARK}'
  dictionaries: System myUserProfile symbolList category: 'fixture'.
'ok'`,
    );
    return transient;
  }

  function searchToolFor(s: ActiveSession): Handler {
    let handler: Handler | undefined;
    const server = {
      tool: (name: string, _d: string, _schema: unknown, h: Handler) => {
        if (name === 'search_method_source') handler = h;
      },
    };
    registerMcpTools(server as unknown as Parameters<typeof registerMcpTools>[0], () => s);
    if (!handler) throw new Error('search_method_source was not registered');
    return handler;
  }

  it('finds methods with a call that does not block VS Code', async () => {
    const s = fixtureSession();
    const blockingCalls = vi.spyOn(s, 'executeAndFetchString');
    const nonBlockingCalls = vi.spyOn(s, 'GciTsNbExecute');

    const reply = await searchToolFor(s)({ term: MARK });

    expect(reply.isError).toBeUndefined();
    expect(reply.content[0].text).toContain('JasperMcpSourceSearchFixture\tinstance\talpha');
    expect(nonBlockingCalls).toHaveBeenCalledTimes(1);
    expect(blockingCalls).not.toHaveBeenCalled();
  });

  it("waits for a user's run already going, then answers", async () => {
    const s = fixtureSession();
    const order: string[] = [];
    const run = q
      .nbQueryExecutorUsing(s)(`(Delay forMilliseconds: 600) wait. 'ran'`)
      .then(() => order.push('run'));

    const reply = await searchToolFor(s)({ term: MARK });
    order.push('search');
    await run;

    expect(order).toEqual(['run', 'search']);
    expect(reply.content[0].text).toContain('alpha');
  });

  it('waits behind a read Jasper itself is making, rather than being refused as busy', async () => {
    const s = fixtureSession();
    const jasperRead = q.queuedNbQueryExecutorUsing(s)(`(Delay forMilliseconds: 600) wait. 'read'`);

    const reply = await searchToolFor(s)({ term: MARK });

    expect(reply.isError).toBeUndefined();
    expect(reply.content[0].text).toContain('alpha');
    await expect(jasperRead).resolves.toBe('read');
  });

  describe('waiting a bounded time for a run', () => {
    it('answers true once a run that ends in time has ended', async () => {
      const s = fixtureSession();
      const run = q.nbQueryExecutorUsing(s)(`(Delay forMilliseconds: 300) wait. 'ran'`);

      await expect(q.waitForRunUpTo(s, 5_000)).resolves.toBe(true);
      await expect(run).resolves.toBe('ran');
    });

    it('answers false when a run still holds the session at the limit, and sends nothing', async () => {
      const s = fixtureSession();
      const run = q.nbQueryExecutorUsing(s)(`(Delay forMilliseconds: 1500) wait. 'ran'`);
      const sent = vi.spyOn(s, 'GciTsNbExecute');
      const started = performance.now();

      await expect(q.waitForRunUpTo(s, 300)).resolves.toBe(false);

      expect(performance.now() - started).toBeLessThan(1_200);
      expect(sent).not.toHaveBeenCalled();
      await expect(run).resolves.toBe('ran');
    });
  });
});
