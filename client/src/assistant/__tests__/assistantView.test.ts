// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { answerText } from '../answerFormats';

beforeAll(() => {
  new Function(fs.readFileSync(path.resolve(__dirname, '../assistantView.js'), 'utf8'))();
});

const PAGE =
  '<div id="status" class="status" hidden></div><main id="log"></main>' +
  '<div id="about" hidden><span id="aboutLabel"></span><button id="aboutClear"></button></div>' +
  '<div id="working" hidden><span id="workingLabel"></span><span id="workingTime"></span></div>' +
  '<input type="checkbox" id="guiUpdates" checked>' +
  '<input type="checkbox" id="savePrompts"><button id="clearHistory"></button>' +
  '<form id="composer"><textarea id="input"></textarea><button id="newConversation"></button>' +
  '<button id="stop" hidden></button><button id="send"></button></form>';

/** The page, opened on `state`: what VS Code hands back to a tab it restored. */
function mount(state?: unknown): { postMessage: ReturnType<typeof vi.fn> } {
  document.body.innerHTML = PAGE;
  const view = (
    window as unknown as { JasperAssistantView: { init: (d: Document, v: unknown) => void } }
  ).JasperAssistantView;
  const vscode = { postMessage: vi.fn(), getState: () => state, setState: vi.fn() };
  view.init(document, vscode);
  return vscode;
}

function post(data: Record<string, unknown>): void {
  window.dispatchEvent(new MessageEvent('message', { data }));
}

function statusAfter(session: string | null): HTMLElement {
  mount();
  post({ command: 'toolSession', session });
  return document.getElementById('status')!;
}

describe("the assistant's status line", () => {
  it('names the session the tools act on', () => {
    const status = statusAfter('DataCurator on gs64stone (id 1)');

    expect(status.textContent).toBe('Tools act on: DataCurator on gs64stone (id 1)');
    expect(status.classList.contains('alert')).toBe(false);
  });

  it('stands out, and says to log in, when no session is logged in', () => {
    const status = statusAfter(null);

    expect(status.classList.contains('alert')).toBe(true);
    expect(status.textContent).toMatch(/No GemStone session is logged in.*Log in, then ask\./);
  });

  it('never asks to claim the MCP server, which the assistant does not need', () => {
    const status = statusAfter('DataCurator on gs64stone (id 1)');

    expect(status.querySelector('button')).toBeNull();
  });
});

describe('a reopened assistant panel', () => {
  it('shows the conversation so far, questions and answers in order', () => {
    mount();

    post({
      command: 'replay',
      log: [
        { command: 'user', text: 'How many classes?' },
        {
          command: 'event',
          event: { type: 'assistant', message: { content: [{ type: 'text', text: 'Three.' }] } },
        },
        { command: 'event', event: { type: 'result', subtype: 'success', duration_ms: 1500 } },
      ],
    });

    const log = document.getElementById('log')!;
    expect(log.textContent).toMatch(/How many classes\?.*Three\..*1\.5s/s);
    expect(document.getElementById('send')!.hasAttribute('disabled')).toBe(false);
  });

  it('replaces what it showed rather than adding to it', () => {
    mount();
    const once = { command: 'replay', log: [{ command: 'user', text: 'Hello' }] };

    post(once);
    post(once);

    expect(document.querySelectorAll('#log .msg.user').length).toBe(1);
  });
});

describe('a question moved from an Ask pop-up', () => {
  it('shows where it was asked, the question, and the answer, as an exchange', () => {
    mount();

    post({
      command: 'carried',
      about: 'How System commits',
      question: 'Local commit versus commit?',
      answer: 'A `_localCommit:` skips the coordinator.',
    });

    const user = document.querySelector('#log .msg.user')!;
    const answer = document.querySelector('#log .msg.assistant')!;
    expect(user.querySelector('.about-line')!.textContent).toBe('Asked in: How System commits');
    expect(user.textContent).toContain('Local commit versus commit?');
    expect(answer.querySelector('code')!.textContent).toBe('_localCommit:');
  });
});

describe('the banner under a result shown in Jasper', () => {
  function showResult(
    tool: string,
    input: Record<string, unknown> = {},
    reply = 'Showing 3.',
  ): HTMLButtonElement | null {
    post({
      command: 'event',
      event: {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 't1', name: `mcp__jasper__${tool}`, input }],
        },
      },
    });
    post({
      command: 'event',
      event: {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: reply }] },
      },
    });
    return document.querySelector<HTMLButtonElement>('.gui-result button');
  }

  it.each([
    'rename_method_in_jasper',
    'rename_instance_variable_in_jasper',
    'rename_class_in_jasper',
    'change_method_signature_in_jasper',
    'push_methods_in_jasper',
    'move_methods_in_jasper',
    'move_instance_variable_in_jasper',
    'rename_class_variable_in_jasper',
    'add_instance_variable_in_jasper',
    'remove_instance_variable_in_jasper',
    'extract_superclass_in_jasper',
    'split_class_in_jasper',
    'undo_last_change_in_jasper',
  ])('marks what %s opened in Jasper, under its card', (tool) => {
    mount();

    showResult(tool);

    expect(document.querySelector('.gui-result')).not.toBeNull();
  });

  it('brings up GemStone Search for a regular-expression search', () => {
    mount();

    const button = showResult('show_regex_source_search');

    expect(button!.textContent).toBe('Show GemStone Search');
  });

  it('offers Show Answer As for a hierarchy', () => {
    mount();
    post({
      command: 'answerFormats',
      menu: { hierarchy: { suggested: [{ id: 'hierarchy', label: 'By Hierarchy' }], more: [] } },
    });

    showResult('show_hierarchy_in_search', { title: 'Hierarchy of Collection' });

    expect(document.querySelector('.show-as button')!.textContent).toBe('By Hierarchy');
  });

  it('offers Show Answer As for a timeline, with Timeline pressed', () => {
    mount();
    post({
      command: 'answerFormats',
      menu: { timeline: { suggested: [{ id: 'timeline', label: 'Timeline' }], more: [] } },
    });

    showResult('show_timeline_in_jasper', { title: 'Who held which lock' });

    const pressed = document.querySelector('.show-as button[aria-pressed="true"]');
    expect(pressed!.textContent).toBe('Timeline');
  });

  it('offers Show Answer As for marked frames, saying how many', () => {
    mount();
    post({
      command: 'answerFormats',
      menu: { frames: { suggested: [{ id: 'frames', label: 'Debugger Frames' }], more: [] } },
    });

    showResult(
      'mark_frames_in_jasper',
      { title: 'Why nil' },
      "Will mark 2 frames in the Debugger's stack, when your answer is finished.",
    );

    const card = document.querySelector('.answer-card')!;
    expect(card.querySelector('[aria-pressed="true"]')!.textContent).toBe('Debugger Frames');
    expect(card.querySelector('.count')!.textContent).toBe('2 frames');
  });

  it('shows one card for the parts of one proposal, and one each for separate proposals', () => {
    mount();
    post({
      command: 'answerFormats',
      menu: { changes: { suggested: [{ id: 'changes', label: 'Proposed Changes' }], more: [] } },
    });
    const of = (number: number) => ({ title: 'Model', part: { number, of: 2 } });

    showResult('propose_changes_in_jasper', of(1));
    showResult('propose_changes_in_jasper', { title: 'Fix' });
    showResult('propose_changes_in_jasper', of(2));

    const titles = [...document.querySelectorAll('.answer-card .headline')];
    expect(titles.map((t) => t.textContent)).toEqual(['Fix', 'Model']);
  });

  it('offers Show Answer As for highlighted code, with Highlights pressed', () => {
    mount();
    post({
      command: 'answerFormats',
      menu: { highlights: { suggested: [{ id: 'highlights', label: 'Highlights' }], more: [] } },
    });

    showResult('highlight_code_in_jasper', { title: 'Where addAll: adds' });

    const pressed = document.querySelector('.show-as button[aria-pressed="true"]');
    expect(pressed!.textContent).toBe('Highlights');
  });

  it('offers Show Answer As for an inspected object, with Inspector pressed', () => {
    mount();
    post({
      command: 'answerFormats',
      menu: { object: { suggested: [{ id: 'inspector', label: 'Inspector' }], more: [] } },
    });

    showResult('inspect_in_jasper', { title: 'The Config global' });

    const pressed = document.querySelector('.show-as button[aria-pressed="true"]');
    expect(pressed!.textContent).toBe('Inspector');
  });

  it('offers Show Answer As for what points at an object, with Reference Graph pressed', () => {
    mount();
    post({
      command: 'answerFormats',
      menu: {
        references: { suggested: [{ id: 'referenceGraph', label: 'Reference Graph' }], more: [] },
      },
    });

    showResult('show_references_in_jasper', { title: 'What points at Config' });

    const pressed = document.querySelector('.show-as button[aria-pressed="true"]');
    expect(pressed!.textContent).toBe('Reference Graph');
  });

  it('says on hover what each button does and what its format is good for', () => {
    mount();
    post({
      command: 'answerFormats',
      menu: {
        profile: {
          suggested: [
            { id: 'flameGraph', label: 'Flame Graph', use: 'Where a run spends its time.' },
            { id: 'table', label: 'Table', use: 'Rows and columns.' },
          ],
          more: [],
        },
      },
    });

    showResult('profile_in_jasper', { title: 'Profile of the commit' });

    expect(
      Array.from(document.querySelectorAll<HTMLButtonElement>('.show-as button')).map(
        (b) => b.title,
      ),
    ).toEqual([
      'Shown as Flame Graph: click to bring it up.\nWhere a run spends its time.',
      'Show it as Table.\nRows and columns.',
    ]);
  });

  it('has no button for what opens in the Explorer', () => {
    mount();

    const button = showResult('show_class_in_explorer');

    expect(button).toBeNull();
  });
});

describe('Show Answer As, under a list shown in Jasper', () => {
  const menu = {
    methods: {
      suggested: [
        { id: 'list', label: 'List' },
        { id: 'byClass', label: 'By Class' },
      ],
      more: [{ id: 'trail', label: 'Steps' }],
    },
  };

  function showList(title: string): void {
    post({ command: 'answerFormats', menu });
    post({
      command: 'event',
      event: {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 't1',
              name: 'mcp__jasper__show_methods_in_search',
              input: { title, code: 'x' },
            },
          ],
        },
      },
    });
    post({
      command: 'event',
      event: {
        type: 'user',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Will show 3 methods.' }],
        },
      },
    });
  }
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('.show-as button')];
  const pressed = () =>
    buttons()
      .filter((b) => b.getAttribute('aria-pressed') === 'true')
      .map((b) => b.textContent);

  it('offers the formats that fit, with the one shown pressed, and More… for the rest', () => {
    mount();

    showList('Methods in Library');

    expect(buttons().map((b) => b.textContent)).toEqual(['List', 'By Class', 'More…']);
    expect(pressed()).toEqual(['List']);
  });

  it('asks for the answer in the format clicked', () => {
    const vscode = mount();
    showList('Methods in Library');

    buttons()[1].click();

    expect(vscode.postMessage).toHaveBeenCalledWith({
      command: 'showAs',
      title: 'Methods in Library',
      format: 'byClass',
    });
  });

  it("brings up the list's tab, saying in which format, when the format it shows is clicked", () => {
    const vscode = mount();
    showList('Methods in Library');

    buttons()[0].click();

    expect(vscode.postMessage).toHaveBeenCalledWith({
      command: 'revealResults',
      title: 'Methods in Library',
      format: 'list',
    });
  });

  it('names the list and its size, not what will happen once the answer ends', () => {
    mount();

    showList('Methods in Library');

    const card = document.querySelector('.gui-result')!;
    expect(card.querySelector('.headline')!.textContent).toBe('Methods in Library');
    expect(card.querySelector('.count')!.textContent).toBe('3 methods');
  });

  it('moves the card under the answer once the answer ends', () => {
    mount();
    showList('Methods in Library');

    post({
      command: 'event',
      event: {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'Here they are.' }] },
      },
    });
    post({ command: 'event', event: { type: 'result', subtype: 'success' } });

    const log = document.getElementById('log')!;
    expect(log.lastElementChild!.classList.contains('gui-result')).toBe(true);
  });

  it('asks which other format to use from More…', () => {
    const vscode = mount();
    showList('Methods in Library');

    buttons()[2].click();

    expect(vscode.postMessage).toHaveBeenCalledWith({
      command: 'showAsMore',
      title: 'Methods in Library',
    });
  });

  it('presses the format the answer is shown in once it is redrawn', () => {
    mount();
    showList('Methods in Library');

    post({ command: 'shownAs', title: 'Methods in Library', format: 'byClass' });

    expect(pressed()).toEqual(['By Class']);
  });

  it('gives a format picked from More… a pressed button of its own until another is picked', () => {
    const vscode = mount();
    showList('Methods in Library');

    post({ command: 'shownAs', title: 'Methods in Library', format: 'trail' });
    const labels = buttons().map((b) => b.textContent);
    const pressedThen = pressed();
    buttons()
      .find((b) => b.textContent === 'Steps')!
      .click();
    post({ command: 'shownAs', title: 'Methods in Library', format: 'list' });

    expect(labels).toEqual(['List', 'By Class', 'Steps', 'More…']);
    expect(pressedThen).toEqual(['Steps']);
    expect(vscode.postMessage).toHaveBeenCalledWith({
      command: 'revealResults',
      title: 'Methods in Library',
      format: 'trail',
    });
    expect(buttons().map((b) => b.textContent)).toEqual(['List', 'By Class', 'More…']);
    expect(pressed()).toEqual(['List']);
  });

  it('shows a list written out by Jasper apart from the answers', () => {
    mount();

    post({ command: 'shown', text: '**Methods in Library**' });

    const shown = document.querySelector('.msg.shown')!;
    expect(shown.textContent).toContain('Shown by Jasper');
    expect(shown.querySelector('strong')!.textContent).toBe('Methods in Library');
  });
});

describe('tests the assistant ran', () => {
  function ran(result: string): void {
    post({
      command: 'answerFormats',
      menu: {
        testExplorer: {
          suggested: [
            { id: 'testPanel', label: 'Test Explorer' },
            { id: 'table', label: 'Table' },
            { id: 'text', label: 'Text in Chat' },
          ],
          more: [],
        },
      },
    });
    post({
      command: 'event',
      event: {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 't1',
              name: 'mcp__jasper__run_tests_in_jasper',
              input: { title: 'Order tests', tests: [{ className: 'OrderTest' }] },
            },
          ],
        },
      },
    });
    post({
      command: 'event',
      event: {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: result }] },
      },
    });
  }

  it('get a card naming the run and how many tests ran, the Test Explorer pressed', () => {
    mount();

    ran(
      'Will show the results in the Test Explorer when your answer is finished. ' +
        'Ran 12 tests: 11 passed, 1 failed, 0 errors.',
    );

    const card = document.querySelector('.answer-card')!;
    expect(card.querySelector('.headline')!.textContent).toBe('Order tests');
    expect(card.querySelector('.count')!.textContent).toBe('12 tests');
    expect(card.querySelector('button[aria-pressed="true"]')!.textContent).toBe('Test Explorer');
  });

  it('offer no formats when no test ran', () => {
    mount();

    ran('No tests ran.\n- OrderTest is not a test class.');

    expect(document.querySelector('.answer-card')).toBeNull();
  });
});

describe('a method history or configuration the assistant opened', () => {
  const menu = {
    methodHistory: {
      suggested: [
        { id: 'historyPanel', label: 'Method History' },
        { id: 'text', label: 'Text in Chat' },
        { id: 'table', label: 'Table' },
      ],
      more: [],
    },
  };
  function opened(input: Record<string, unknown>, result: string): void {
    post({ command: 'answerFormats', menu });
    post({
      command: 'event',
      event: {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'h1',
              name: 'mcp__jasper__show_method_history_in_jasper',
              input,
            },
          ],
        },
      },
    });
    post({
      command: 'event',
      event: {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'h1', content: result }] },
      },
    });
  }

  it('gets a card named as Jasper names the answer, its panel pressed, Text in Chat beside it', () => {
    const vscode = mount();
    opened(
      { className: 'OrderLine', selector: 'new', classSide: true },
      'Will open the Method History of OrderLine class>>new when your answer is finished. 3 versions of OrderLine class>>new, newest first:\n- [3] …',
    );

    const card = document.querySelector('.answer-card')!;
    [...card.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent === 'Text in Chat')!
      .click();

    expect(card.querySelector('.headline')!.textContent).toBe('History of OrderLine class>>new');
    expect(card.querySelector('.count')!.textContent).toBe('3 versions');
    expect(card.querySelector('button[aria-pressed="true"]')!.textContent).toBe('Method History');
    expect(vscode.postMessage).toHaveBeenCalledWith({
      command: 'showAs',
      title: 'History of OrderLine class>>new',
      format: 'text',
    });
  });

  it('offers no formats when there was nothing to show', () => {
    mount();
    opened(
      { className: 'OrderLine', selector: 'total' },
      'No recorded history for OrderLine>>total yet.',
    );

    expect(document.querySelector('.answer-card')).toBeNull();
  });

  it('gets no card when Jasper showed nothing, though the answer has a title', () => {
    mount();
    post({ command: 'answerFormats', menu: { rootPath: menu.methodHistory } });
    post({
      command: 'event',
      event: {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'p1',
              name: 'mcp__jasper__show_path_to_root_in_jasper',
              input: { title: 'Why it is alive', code: 'x' },
            },
          ],
        },
      },
    });

    post({
      command: 'event',
      event: {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'p1',
              content: 'Nothing was shown: the session has uncommitted changes.',
            },
          ],
        },
      },
    });

    expect(document.querySelector('.answer-card')).toBeNull();
  });

  it.each([
    'Nothing was highlighted. Not in its source, so not highlighted: "x".',
    'There is no method Bag>>ghost, so nothing was highlighted.',
  ])('gets no card when no code was highlighted: %s', (reply) => {
    mount();
    post({ command: 'answerFormats', menu: { highlights: menu.methodHistory } });
    post({
      command: 'event',
      event: {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'h1',
              name: 'mcp__jasper__highlight_code_in_jasper',
              input: { title: 'Where it adds', className: 'Bag', selector: 'ghost' },
            },
          ],
        },
      },
    });

    post({
      command: 'event',
      event: {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'h1', content: reply }] },
      },
    });

    expect(document.querySelector('.answer-card')).toBeNull();
  });
});

describe('a table in the chat', () => {
  it('is drawn as a table, its bars escaped where a cell holds one', () => {
    mount();

    post({ command: 'shown', text: '| Scope | Value |\n| --- | --- |\n| Stone | a \\| b |' });

    const table = document.querySelector('#log table')!;
    expect([...table.querySelectorAll('th')].map((c) => c.textContent)).toEqual(['Scope', 'Value']);
    expect([...table.querySelectorAll('td')].map((c) => c.textContent)).toEqual(['Stone', 'a | b']);
  });
  it('shows every cell Jasper writes exactly, whatever backslashes and bars it holds', () => {
    mount();
    const cells = ['C:\\temp\\', 'a\\|b', 'x|y', '\\\\', 'plain'];

    post({
      command: 'shown',
      text: answerText({
        kind: 'table',
        title: 'Awkward cells',
        columns: ['Value'],
        rows: cells.map((c) => ({ cells: [c] })),
      }),
    });

    const shown = [...document.querySelectorAll('#log table td')].map((c) => c.textContent);
    expect(shown).toEqual(cells);
  });

  it('keeps a backslash that escapes nothing, as Markdown does', () => {
    mount();

    post({ command: 'shown', text: '| Path |\n| --- |\n| a\\b |' });

    expect(document.querySelector('#log table td')!.textContent).toBe('a\\b');
  });
});

describe('a prompt brought back from a chart', () => {
  it('waits in the message box, unsent, for the user to change it', () => {
    const { postMessage } = mount();

    post({ command: 'draft', text: 'Time each of these 10 steps' });

    const input = document.getElementById('input') as HTMLTextAreaElement;
    expect(input.value).toBe('Time each of these 10 steps');
    expect(document.activeElement).toBe(input);
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ command: 'send' }));
  });
});

describe('asking about a row of Assistant Results', () => {
  const about = () => document.getElementById('about')!;

  it('shows what the next question is about over the input', () => {
    mount();

    post({ command: 'about', label: 'Results 2: SortedCollection>>resort' });

    expect(about().hidden).toBe(false);
    expect(about().textContent).toContain('Results 2: SortedCollection>>resort');
  });

  it('shows it with the question once sent, and then not over the input', () => {
    const vscode = mount();
    post({ command: 'about', label: 'Results 2: SortedCollection>>resort' });
    const input = document.getElementById('input') as HTMLTextAreaElement;
    input.value = 'Tell me more about this';

    document.getElementById('send')!.click();

    const sent = document.querySelector('#log .msg.user')!;
    expect(sent.textContent).toBe(
      'About: Results 2: SortedCollection>>resortTell me more about this',
    );
    expect(about().hidden).toBe(true);
    expect(vscode.postMessage).toHaveBeenCalledWith({
      command: 'send',
      text: 'Tell me more about this',
    });
  });

  it("says in the empty box that the question goes with what About names, until it's gone", () => {
    mount();
    const input = document.getElementById('input') as HTMLTextAreaElement;
    const usual = input.placeholder;

    post({ command: 'about', label: 'Senders: System class>>gemEnvironmentVariable:' });
    const withAbout = input.placeholder;
    document.getElementById('aboutClear')!.click();

    expect(withAbout).toMatch(/question about what About names.*needn't name it/);
    expect(input.placeholder).toBe(usual);
  });

  it('lets the user ask without it', () => {
    const vscode = mount();
    post({ command: 'about', label: 'Results 2: SortedCollection>>resort' });

    document.getElementById('aboutClear')!.click();

    expect(about().hidden).toBe(true);
    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'clearAbout' });
  });
});

describe('/help', () => {
  it('describes the prompt behind each answer, right-click and zooming a timeline', () => {
    const vscode = mount();
    const input = document.getElementById('input') as HTMLTextAreaElement;
    input.value = '/help';

    document.getElementById('send')!.click();

    const help = document.querySelector('#log .msg.assistant')!.textContent;
    expect(help).toMatch(/Prompt.*Edit in Assistant/s);
    expect(help).toMatch(/right-click.*Copy name/s);
    expect(help).toMatch(/zoom.*Show all/s);
    expect(help).toMatch(/Method History.*Session Configuration/s);
    expect(vscode.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ command: 'send' }),
    );
  });

  it('warns that code may commit, abort or change code without a warning when that is not in its text', () => {
    mount();
    const input = document.getElementById('input') as HTMLTextAreaElement;
    input.value = '/help';

    document.getElementById('send')!.click();

    const help = document.querySelector('#log .msg.assistant')!.textContent;
    expect(help).toMatch(/may commit.*compile or delete code.*without a warning/s);
    expect(help).toMatch(/one of your methods that commits/);
  });
});

describe('the cursor in the chat', () => {
  it('goes to the box whenever the panel gets the focus', () => {
    mount();
    (document.getElementById('send') as HTMLButtonElement).focus();

    window.dispatchEvent(new FocusEvent('focus'));

    expect(document.activeElement).toBe(document.getElementById('input'));
  });
});

describe('a request to allow changes', () => {
  const items = [
    { summary: 'Delete class A from UserGlobals' },
    {
      summary: 'Run code that commits or aborts (it sends commitTransaction)',
      code: 'System <b>commit</b>Transaction',
    },
  ];

  it('lists every action ticked, with its code, and allows only those left ticked', () => {
    const { postMessage } = mount();
    post({ command: 'approval', id: 'r1', items });
    const card = document.querySelector('.msg.approval')!;
    const boxes = card.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');

    boxes[1].checked = false;
    card.querySelector<HTMLButtonElement>('.allow')!.click();

    expect(Array.from(boxes).map((b) => b.closest('li')!.textContent.trim())).toEqual([
      'Delete class A from UserGlobals',
      'Run code that commits or aborts (it sends commitTransaction)System <b>commit</b>Transaction',
    ]);
    expect(postMessage).toHaveBeenCalledWith({
      command: 'approvalAnswer',
      id: 'r1',
      allowed: [true, false],
    });
    expect(card.querySelector<HTMLButtonElement>('.allow')!.disabled).toBe(true);
  });

  it('allows nothing when the user allows none', () => {
    const { postMessage } = mount();
    post({ command: 'approval', id: 'r1', items });

    document.querySelector<HTMLButtonElement>('.msg.approval .deny')!.click();

    expect(postMessage).toHaveBeenCalledWith({
      command: 'approvalAnswer',
      id: 'r1',
      allowed: [false, false],
    });
  });

  it('asks about a single action without a tick box', () => {
    mount();

    post({ command: 'approval', id: 'r1', items: items.slice(0, 1) });

    const card = document.querySelector('.msg.approval')!;
    expect(card.querySelector('input')).toBeNull();
    expect(card.querySelector('.allow')!.textContent).toBe('Allow');
  });

  it('turns into what was allowed once answered, in the same place', () => {
    mount();
    post({ command: 'approval', id: 'r1', items });

    post({ command: 'approvalAnswered', id: 'r1', items, allowed: [true, false] });

    const cards = document.querySelectorAll('.msg.approval');
    expect(cards).toHaveLength(1);
    expect(Array.from(cards[0].querySelectorAll('li')).map((li) => li.textContent)).toEqual([
      'Allowed: Delete class A from UserGlobals',
      'Not allowed: Run code that commits or aborts (it sends commitTransaction)',
    ]);
    expect(cards[0].querySelector('button')).toBeNull();
  });
});

describe('a chat that cannot find Claude Code', () => {
  it('says how to fix it, with a button for each way', () => {
    const vscode = mount();

    post({ command: 'claudeStatus', found: null, setting: '' });
    const card = document.querySelector('.msg.claude-missing')!;
    card.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.click());

    expect(card.textContent).toContain('jasper.assistant.claudePath');
    expect(vscode.postMessage.mock.calls.map((c) => c[0])).toEqual([
      { command: 'claudeAction', action: 'install' },
      { command: 'claudeAction', action: 'choose' },
      { command: 'claudeAction', action: 'openSetting' },
      { command: 'claudeAction', action: 'retry' },
    ]);
  });

  it('names every folder Jasper looked in', () => {
    mount();

    post({
      command: 'claudeStatus',
      found: null,
      setting: '',
      folders: ['~/.local/bin', '/usr/local/bin'],
    });

    const text = document.querySelector('.msg.claude-missing')!.textContent;
    expect(text).toContain('~/.local/bin, /usr/local/bin');
  });

  it('names the setting that points at no program', () => {
    mount();

    post({ command: 'claudeStatus', found: null, setting: '/gone/claude' });

    expect(document.querySelector('.msg.claude-missing')!.textContent).toContain(
      'names /gone/claude',
    );
  });

  it('shows one card however often it is told', () => {
    mount();

    post({ command: 'claudeStatus', found: null, setting: '' });
    post({ command: 'claudeStatus', found: null, setting: '' });

    expect(document.querySelectorAll('.msg.claude-missing')).toHaveLength(1);
  });

  it('takes the card away once Claude Code is found', () => {
    mount();
    post({ command: 'claudeStatus', found: null, setting: '' });

    post({ command: 'claudeStatus', found: 'Using Claude Code at /x/claude (from the PATH).' });

    expect(document.querySelector('.msg.claude-missing')).toBeNull();
  });

  it('says it asked the shell only when it did', () => {
    mount();

    post({ command: 'claudeStatus', found: null, setting: '', folders: [], askedShell: true });
    const asked = document.querySelector('.msg.claude-missing')!.textContent;
    post({ command: 'claudeStatus', found: null, setting: '', folders: [], askedShell: false });
    const notAsked = document.querySelector('.msg.claude-missing')!.textContent;

    expect(asked).toContain('then asked the shell your terminal runs where claude is');
    expect(notAsked).not.toContain('shell');
  });

  it('shows what the panel sends in the card as text, never as markup', () => {
    mount();

    post({
      command: 'claudeStatus',
      found: null,
      setting: '',
      folders: ['<i>folder</i>'],
      askedShell: true,
      shellTimeoutSeconds: '<img src=x>',
    });

    const card = document.querySelector('.msg.claude-missing')!;
    expect(card.querySelector('i, img')).toBeNull();
    expect(card.textContent).toContain('<img src=x>');
  });

  it('stops looking busy when it says Claude Code is missing', () => {
    mount();
    (document.getElementById('input') as HTMLTextAreaElement).value = 'a question';
    document.getElementById('composer')!.dispatchEvent(new Event('submit'));
    const busy = !document.getElementById('stop')!.hidden;

    post({ command: 'claudeStatus', found: null, setting: '' });

    expect(busy).toBe(true);
    expect(document.getElementById('stop')!.hidden).toBe(true);
  });

  it('shows nothing when Claude Code is found and nothing was wrong', () => {
    mount();

    post({ command: 'claudeStatus', found: 'Using Claude Code at /x/claude (from the PATH).' });

    expect(document.getElementById('log')!.textContent).toBe('');
  });
});

describe('which Claude Code the chat runs', () => {
  it('is said in a quiet line of its own', () => {
    mount();

    post({ command: 'claudeUsed', text: 'Using Claude Code at /x/claude (from the PATH).' });

    const line = document.querySelector('.msg.meta')!;
    expect(line.textContent).toBe('Using Claude Code at /x/claude (from the PATH).');
  });
});

describe('saved prompts', () => {
  const input = () => document.getElementById('input') as HTMLTextAreaElement;
  const savePrompts = () => document.getElementById('savePrompts') as HTMLInputElement;
  const up = () =>
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  const type = (text: string) => {
    input().value = text;
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  };
  const sent = (vscode: { postMessage: ReturnType<typeof vi.fn> }, command: string) =>
    vscode.postMessage.mock.calls.map((c) => c[0]).filter((m) => m.command === command);

  it('brings back with Up the prompts the extension kept, once the panel opens', () => {
    mount();

    post({ command: 'promptHistory', save: true, prompts: ['older', 'newest'] });
    up();

    expect(input().value).toBe('newest');
    expect(savePrompts().checked).toBe(true);
  });

  it('leaves the box unticked until the extension says the user agreed, sending what Up holds', () => {
    const vscode = mount();
    type('first');

    savePrompts().checked = true;
    savePrompts().dispatchEvent(new Event('change'));

    expect(savePrompts().checked).toBe(false);
    expect(sent(vscode, 'setSavePrompts')).toEqual([
      { command: 'setSavePrompts', on: true, prompts: ['first'] },
    ]);
  });

  it('hands each prompt to the extension to keep only while the box is ticked', () => {
    const vscode = mount();

    type('kept nowhere');
    post({ command: 'stopped' });
    post({ command: 'promptHistory', save: true });
    type('kept');

    expect(sent(vscode, 'savePrompts')).toEqual([
      { command: 'savePrompts', prompts: ['kept nowhere', 'kept'] },
    ]);
  });

  it('brings back no prompts after a restart unless the box is ticked', () => {
    mount({ history: ['my password is X'] });

    post({ command: 'promptHistory', save: false });
    up();

    expect(input().value).toBe('');
  });

  it('brings back with Up the prompts of the conversation shown after a restart, ticked or not', () => {
    mount();
    post({ command: 'promptHistory', save: false });

    post({
      command: 'replay',
      log: [
        { command: 'user', text: 'older' },
        { command: 'error', text: 'x' },
        { command: 'user', text: 'newest' },
      ],
    });
    up();
    const first = input().value;
    up();

    expect([first, input().value]).toEqual(['newest', 'older']);
  });

  it('keeps the prompts of this window, not the conversation shown, when the panel reopens', () => {
    mount();
    post({ command: 'promptHistory', save: false });
    type('typed here');
    post({ command: 'stopped' });

    post({ command: 'replay', log: [{ command: 'user', text: 'from the log' }] });
    up();

    expect(input().value).toBe('typed here');
  });

  it('does not bring back on reopening the prompts Clear history forgot', () => {
    mount();
    post({ command: 'promptHistory', save: false });
    document.getElementById('clearHistory')!.click();

    post({ command: 'replay', log: [{ command: 'user', text: 'forgotten' }] });
    up();

    expect(input().value).toBe('');
  });

  it('brings back the prompts after a restart when the box is ticked', () => {
    mount({ history: ['older', 'newest'] });

    post({ command: 'promptHistory', save: true });
    up();

    expect(input().value).toBe('newest');
  });

  it('keeps for Up the prompts typed in this window when the box is unticked', () => {
    mount();
    post({ command: 'promptHistory', save: true });
    type('typed here');
    post({ command: 'stopped' });

    post({ command: 'promptHistory', save: false });
    up();

    expect(input().value).toBe('typed here');
  });

  it('forgets every earlier prompt on Clear history, and tells the extension', () => {
    const vscode = mount();
    post({ command: 'promptHistory', save: true, prompts: ['secret'] });

    document.getElementById('clearHistory')!.click();
    up();

    expect(input().value).toBe('');
    expect(sent(vscode, 'clearPromptHistory')).toHaveLength(1);
  });
});
