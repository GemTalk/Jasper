import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../browserQueries', () => ({
  executeFetchString: vi.fn((_session: unknown, _code: string) => ''),
  deleteClass: vi.fn(() => ''),
  deleteMethod: vi.fn(() => ''),
  removeDictionary: vi.fn(() => ''),
  compileMethod: vi.fn(() => ''),
  saveClassDefinition: vi.fn(() => ({ className: 'MvBase' })),
  BrowserQueryError: class BrowserQueryError extends Error {},
}));

import * as queries from '../browserQueries';
import { registerMcpTools } from '../mcpTools';
import { onDidChangeMethods } from '../methodsChanged';
import { fakeActiveSession } from './fakeActiveSession';

type Handler = (
  args: Record<string, unknown>,
) => Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }>;

function register(onCodeChanged: (sessionId: number) => void) {
  const tools = new Map<string, Handler>();
  const server = {
    tool: (name: string, _description: string, _schema: unknown, handler: Handler) =>
      tools.set(name, handler),
  };
  registerMcpTools(
    server as unknown as Parameters<typeof registerMcpTools>[0],
    () => fakeActiveSession({ id: 7, gci: {}, handle: {}, stoneVersion: '3.7.4' }),
    () => {},
    undefined,
    undefined,
    onCodeChanged,
  );
  return tools;
}

describe("Jasper's views hear about code an MCP tool deletes", () => {
  const changed = vi.fn();
  let tools: Map<string, Handler>;

  beforeEach(() => {
    vi.clearAllMocks();
    tools = register(changed);
  });

  it('a deleted class is announced for the session it was deleted in', async () => {
    vi.mocked(queries.deleteClass).mockReturnValue('Deleted class: MvBase');

    await tools.get('delete_class')!({ className: 'MvBase', dictionaryName: 'UserGlobals' });

    expect(changed).toHaveBeenCalledWith(7);
  });

  it('a deleted method is announced for the session it was deleted in', async () => {
    vi.mocked(queries.deleteMethod).mockReturnValue('Deleted: MvBase >> total');

    await tools.get('delete_method')!({ className: 'MvBase', isMeta: false, selector: 'total' });

    expect(changed).toHaveBeenCalledWith(7);
  });

  it('a removed dictionary is announced for the session it was removed in', async () => {
    vi.mocked(queries.removeDictionary).mockReturnValue('Removed dictionary: MvDict');

    await tools.get('remove_dictionary')!({ dictionaryName: 'MvDict' });

    expect(changed).toHaveBeenCalledWith(7);
  });

  it('nothing is announced when there was nothing to delete', async () => {
    vi.mocked(queries.deleteClass).mockReturnValue('Class not found: MvBase');
    vi.mocked(queries.deleteMethod).mockReturnValue('Selector not found: MvBase >> total');
    vi.mocked(queries.removeDictionary).mockReturnValue('Dictionary not found');

    await tools.get('delete_class')!({ className: 'MvBase', dictionaryName: 'UserGlobals' });
    await tools.get('delete_method')!({ className: 'MvBase', isMeta: false, selector: 'total' });
    await tools.get('remove_dictionary')!({ dictionaryName: 'MvDict' });

    expect(changed).not.toHaveBeenCalled();
  });

  it('nothing is announced when the stone refuses the delete', async () => {
    vi.mocked(queries.deleteClass).mockImplementation(() => {
      throw new Error('not writable');
    });

    const result = await tools.get('delete_class')!({
      className: 'MvBase',
      dictionaryName: 'UserGlobals',
    });

    expect(result.isError).toBe(true);
    expect(changed).not.toHaveBeenCalled();
  });
});

describe("Jasper's views hear about code an MCP tool compiles", () => {
  const changed = vi.fn();
  const methodsChanged = vi.fn();
  let tools: Map<string, Handler>;
  let subscription: { dispose(): void };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(queries.compileMethod).mockReset().mockReturnValue('');
    vi.mocked(queries.saveClassDefinition).mockReset().mockReturnValue({ className: 'MvBase' });
    tools = register(changed);
    subscription = onDidChangeMethods(methodsChanged);
  });

  afterEach(() => subscription.dispose());

  const compile = () =>
    tools.get('compile_method')!({
      className: 'MvBase',
      isMeta: false,
      category: 'accessing',
      source: 'total ^0',
    });

  it('a compiled method tells the senders and implementors counts they may be out of date', async () => {
    await compile();

    expect(methodsChanged).toHaveBeenCalledTimes(1);
  });

  it('a defined class is announced for the session it was defined in', async () => {
    await tools.get('compile_class_definition')!({ source: "Object subclass: 'MvBase'" });

    expect(changed).toHaveBeenCalledWith(7);
  });

  it('nothing is announced when the stone refuses the compile or the definition', async () => {
    vi.mocked(queries.compileMethod).mockImplementation(() => {
      throw new Error('not writable');
    });
    vi.mocked(queries.saveClassDefinition).mockImplementation(() => {
      throw new Error('not writable');
    });

    expect((await compile()).isError).toBe(true);
    await tools.get('compile_class_definition')!({ source: "Object subclass: 'MvBase'" });

    expect(methodsChanged).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });
});
