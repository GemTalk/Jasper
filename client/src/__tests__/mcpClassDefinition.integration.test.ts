// An agent changing a class's definition through either MCP server, end to end on a real stone:
// the tool handler, the save it makes, and what the agent is told. Each guarantee of the
// definition editor's save (redefineClass.integration.test.ts) is checked through both tools.
import * as path from 'path';
import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import { useIntegrationTest } from './useIntegrationTest';
import { GciLibrary } from '../gciLibrary';
import { testActiveSession } from './testActiveSession';
import * as q from '../browserQueries';
import { registerMcpTools, type McpUiHooks } from '../mcpTools';

/** The standalone server's tools, loaded as vitest runs the test: the client's build cannot take
 *  in mcp-server's sources (they sit outside its rootDir), so the path is one tsc does not follow. */
type RegisterTools = (
  server: { tool: (name: string, d: string, s: unknown, h: Handler) => void },
  session: { executeFetchString: (code: string) => string },
) => void;
const standaloneTools = path.resolve(__dirname, '../../../mcp-server/src/tools.ts');
const loadStandalone = async (): Promise<RegisterTools> =>
  ((await import(standaloneTools)) as { registerTools: RegisterTools }).registerTools;

type Handler = (
  args: Record<string, unknown>,
) => Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }>;

const CLS = 'JfpMcpAccount';
const SUB = 'JfpMcpSavings';
const SUBSUB = 'JfpMcpIsa';
const DICT = 'UserGlobals';

const definition = (name: string, sup: string, ivars: string, classVars = ''): string =>
  `${sup} subclass: '${name}' instVarNames: #(${ivars}) classVars: #(${classVars}) ` +
  `classInstVars: #() poolDictionaries: #() inDictionary: ${DICT}`;

describe.each(['Jasper', 'standalone'] as const)(
  "changing a class's definition through the %s MCP server (integration)",
  (server) => {
    let gci: GciLibrary;
    let handle: unknown;
    useIntegrationTest((testContext) => {
      gci = testContext.gciLibrary;
      handle = testContext.session;
    });

    const session = () => testActiveSession(gci, handle);
    const exec = (code: string): string => q.executeFetchString(session(), code);
    const ask = (expr: string): string => exec(`(${expr}) printString`);
    const define = (name: string, sup: string, ivars: string, classVars = ''): void => {
      q.compileClassDefinition(session(), definition(name, sup, ivars, classVars));
    };
    const compile = (name: string, source: string, category = 'accessing', meta = false) => {
      q.compileMethod(session(), name, meta, category, source, 0, DICT);
    };

    /** The `compile_class_definition` tool of this server, as an agent calls it. */
    async function compileTool(): Promise<Handler> {
      const tools = new Map<string, Handler>();
      const host = {
        tool: (name: string, _d: string, _s: unknown, handler: Handler) => tools.set(name, handler),
      };
      if (server === 'Jasper') {
        registerMcpTools(
          host as unknown as Parameters<typeof registerMcpTools>[0],
          session,
          () => {},
          {} as McpUiHooks,
        );
      } else {
        (await loadStandalone())(host, { executeFetchString: exec });
      }
      return tools.get('compile_class_definition')!;
    }

    /** Save `source` through the tool, answering the text the agent reads. */
    async function save(source: string): Promise<string> {
      const answer = await (await compileTool())({ source });
      expect(answer.isError ?? false).toBe(false);
      return answer.content[0].text;
    }

    /** The account class with `balance` and a method on each side, plus a subclass chain. */
    const defineHierarchy = (): void => {
      define(CLS, 'Object', 'balance');
      compile(CLS, 'balance\n  ^ balance', 'reading');
      compile(CLS, 'deposit: n\n  balance := (balance ifNil: [0]) + n', 'writing');
      compile(CLS, 'kind\n  ^ #account');
      compile(CLS, 'open\n  ^ self new', 'instance creation', true);
      define(SUB, CLS, 'rate', 'Floor');
      compile(SUB, 'rate\n  ^ rate', 'reading');
      compile(SUB, 'setFloor\n  Floor := 7', 'setup', true);
      compile(SUB, 'floor\n  ^ Floor', 'setup', true);
      exec(
        `${SUB} setFloor. ${SUB} comment: 'a savings account'. ${SUB} category: 'Jfp-Savings'. 'ok'`,
      );
      define(SUBSUB, SUB, '');
      compile(SUBSUB, 'tax\n  ^ 0', 'reading');
    };

    it('keeps every method of the class on both sides, in the same categories, and says so', async () => {
      defineHierarchy();

      const said = await save(definition(CLS, 'Object', 'balance owner'));

      expect(ask(`${CLS} classHistory size`)).toBe('2');
      expect(ask(`${CLS} categoryOfSelector: #deposit:`)).toBe("#'writing'");
      expect(ask(`${CLS} class categoryOfSelector: #open`)).toBe("#'instance creation'");
      expect(ask(`(${CLS} new deposit: 5; yourself) balance`)).toBe('5');
      expect(said).toContain(`Class: ${CLS}. Its shape changed`);
      expect(said).not.toContain('not compile');
    });

    it('copies a method the compiler only warns about', async () => {
      defineHierarchy();
      compile(CLS, 'sum: c\n  ^ c inject: 0 into: [:acc :each | acc + each]');
      compile(CLS, 'spare\n  | unused |\n  ^ 1');

      const said = await save(definition(CLS, 'Object', 'balance each'));

      expect(ask(`${CLS} new sum: #(1 2)`)).toBe('3');
      expect(ask(`${CLS} new spare`)).toBe('1');
      expect(said).not.toContain('not compile');
    });

    it('names every method that no longer compiles, with its error, and keeps the rest', async () => {
      defineHierarchy();

      const said = await save(definition(CLS, 'Object', 'owner'));

      expect(said).toContain(`${CLS}>>balance (undefined symbol: balance)`);
      expect(said).toContain(`${CLS}>>deposit: (undefined symbol: balance)`);
      expect(ask(`${CLS} includesSelector: #kind`)).toBe('true');
      expect(ask(`${CLS} includesSelector: #balance`)).toBe('false');
    });

    it('gives every subclass, at every depth, a new version with its methods, and names them', async () => {
      defineHierarchy();

      const said = await save(definition(CLS, 'Object', 'balance owner'));

      expect(ask(`${SUB} superclass == ${CLS}`)).toBe('true');
      expect(ask(`${SUBSUB} superclass == ${SUB}`)).toBe('true');
      expect(ask(`${SUB} allInstVarNames`)).toBe("anArray( #'balance', #'owner', #'rate')");
      expect(ask(`${SUBSUB} new tax`)).toBe('0');
      expect(said).toContain(`Its subclasses ${SUB}, ${SUBSUB} were given new versions too`);
    });

    it("keeps a subclass's class-variable values, comment and class category", async () => {
      defineHierarchy();

      await save(definition(CLS, 'Object', 'balance owner'));

      expect(ask(`${SUB} floor`)).toBe('7');
      expect(ask(`${SUB} _extraDictAt: #comment`)).toBe("'a savings account'");
      expect(ask(`${SUB} category`)).toBe("'Jfp-Savings'");
    });

    it('names a subclass method that uses an instance variable the class no longer has', async () => {
      defineHierarchy();
      compile(SUB, 'doubled\n  ^ balance * 2');

      const said = await save(definition(CLS, 'Object', 'owner'));

      expect(said).toContain(`${SUB}>>doubled (undefined symbol: balance)`);
    });

    it('names a subclass it could not give a new version, and why', async () => {
      defineHierarchy();
      exec(`${DICT} at: #JfpMcpAlias put: ${SUB}. ${DICT} removeKey: #${SUB}. 'ok'`);

      const said = await save(definition(CLS, 'Object', 'balance owner'));

      expect(said).toContain(
        `${SUB} could not be given a new version (not bound under its own name in your symbol list)`,
      );
    });

    it('leaves an older version of a subclass alone', async () => {
      defineHierarchy();
      define(SUB, CLS, 'rate interest', 'Floor');

      await save(definition(CLS, 'Object', 'balance owner'));

      expect(ask(`${SUB} allInstVarNames`)).toBe(
        "anArray( #'balance', #'owner', #'rate', #'interest')",
      );
    });

    it('changes nothing, and says only the class, when the shape stays the same', async () => {
      defineHierarchy();

      const said = await save(definition(CLS, 'Object', 'balance'));

      expect(said).toBe(`Class: ${CLS}`);
      expect(ask(`${CLS} classHistory size`)).toBe('1');
    });

    it('creates a class that did not exist', async () => {
      const said = await save(definition(CLS, 'Object', 'balance'));

      expect(said).toBe(`Class: ${CLS}`);
      expect(ask(`${CLS} instVarNames`)).toBe("anArray( #'balance')");
    });

    it('reports a definition that does not compile, and changes nothing', async () => {
      defineHierarchy();

      const answer = await (
        await compileTool()
      )({
        source: `Object subclass: '${CLS}' instVarNames: #(owner`,
      });

      expect(answer.isError).toBe(true);
      expect(ask(`${CLS} instVarNames`)).toBe("anArray( #'balance')");
    });
  },
);
