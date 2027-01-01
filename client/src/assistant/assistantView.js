// Webview side of the Jasper Assistant: renders Claude Code's stream-json events as a chat.
//
// Streamed text deltas go into a provisional "live" block; each complete `assistant` event
// replaces it with the final content, so a missed or reordered delta never corrupts the log.
(function () {
  const TOOL_PREFIX = 'mcp__jasper__';
  // Tools whose result is shown in a Jasper view rather than in the chat.
  const GUI_TOOLS = new Set([
    'show_regex_source_search',
    'show_methods_in_search',
    'show_classes_in_search',
    'show_trail_in_search',
    'show_hierarchy_in_search',
    'show_table_in_jasper',
    'show_bar_chart_in_jasper',
    'show_line_chart_in_jasper',
    'show_timeline_in_jasper',
    'profile_in_jasper',
    'show_call_graph_in_jasper',
    'show_sequence_diagram_in_jasper',
    'show_method_cards_in_jasper',
    'show_class_diagram_in_jasper',
    'propose_changes_in_jasper',
    'highlight_code_in_jasper',
    'mark_frames_in_jasper',
    'inspect_in_jasper',
    'show_references_in_jasper',
    'show_path_to_root_in_jasper',
    'show_class_in_explorer',
    'show_method_history_in_jasper',
    'show_configuration_in_jasper',
    'run_tests_in_jasper',
    'debug_test_in_jasper',
    'show_example_in_workspace',
    'rename_method_in_jasper',
    'rename_instance_variable_in_jasper',
    'push_methods_in_jasper',
    'move_methods_in_jasper',
    'move_class_in_jasper',
    'move_instance_variable_in_jasper',
    'rename_class_in_jasper',
    'change_method_signature_in_jasper',
    'rename_class_variable_in_jasper',
    'add_instance_variable_in_jasper',
    'remove_instance_variable_in_jasper',
    'extract_superclass_in_jasper',
    'split_class_in_jasper',
    'undo_last_change_in_jasper',
  ]);
  // The list tools, by the kind of answer each finds. Their card offers Show Answer As, whose
  // pressed button also brings up the list's tab; the other GUI tools' cards have a plain button,
  // or none for what opens in the Explorer or a Workspace.
  const ANSWER_KIND = {
    show_methods_in_search: () => 'methods',
    show_classes_in_search: (input) => (input.withMethods ? 'classesWithMethods' : 'classes'),
    show_trail_in_search: () => 'trail',
    show_hierarchy_in_search: () => 'hierarchy',
    show_table_in_jasper: () => 'table',
    show_bar_chart_in_jasper: () => 'barChart',
    show_line_chart_in_jasper: () => 'lineChart',
    show_timeline_in_jasper: () => 'timeline',
    profile_in_jasper: () => 'profile',
    show_call_graph_in_jasper: () => 'callGraph',
    show_sequence_diagram_in_jasper: () => 'sequence',
    show_method_cards_in_jasper: () => 'cards',
    show_class_diagram_in_jasper: () => 'classDiagram',
    propose_changes_in_jasper: () => 'changes',
    highlight_code_in_jasper: () => 'highlights',
    mark_frames_in_jasper: () => 'frames',
    inspect_in_jasper: () => 'object',
    show_references_in_jasper: () => 'references',
    show_path_to_root_in_jasper: () => 'rootPath',
    show_method_history_in_jasper: () => 'methodHistory',
    show_configuration_in_jasper: () => 'configuration',
    run_tests_in_jasper: () => 'testExplorer',
  };
  // The answers whose tools take no title, named as Jasper names them (methodHistoryTitle and
  // configurationTitle in answerFormats.ts), so Show Answer As finds the answer by its card.
  const ANSWER_TITLE = {
    show_method_history_in_jasper: (input) =>
      'History of ' + input.className + (input.classSide ? ' class' : '') + '>>' + input.selector,
    show_configuration_in_jasper: (input) =>
      input.filter && input.filter.trim()
        ? 'Configuration: ' + input.filter.trim()
        : 'Configuration',
  };
  const REVEAL_BUTTON = {
    show_regex_source_search: { label: 'Show GemStone Search', command: 'revealSearch' },
  };

  const HELP_TEXT = [
    '**Jasper Assistant (experimental)**',
    'Ask in plain words about the code in the GemStone session named at the top, or ask for new classes. Answers come from the Claude Code installed on this machine, which reads your session through Jasper; the time and cost of each answer show under it.',
    '### Commands',
    '- `/help` shows this.',
    '- `/clear` or `/new` starts a fresh conversation, the same as **Clear**.',
    '### Keys',
    '- **Enter** sends; **Shift+Enter** starts a new line.',
    '- **Up** and **Down** bring back earlier messages (on the first or last line of the box). They last until VS Code closes, and the messages of a conversation shown again after a restart come back too; tick **Save my prompts between sessions** to keep the last 200 on disk, in plain text, for this workspace. **Clear history** forgets them all.',
    '### Buttons',
    '- **Clear** starts a fresh conversation; the assistant forgets the earlier questions. Until then, the conversation is kept, even when you close this panel or restart VS Code; the `jasper.assistant.restoreAfterRestart` setting turns off keeping it across a restart.',
    '- **Stop** cancels the answer in progress; your next message continues the same conversation.',
    '### Changes that need your approval',
    "- Before the assistant commits, aborts, removes a dictionary, or runs code that commits, aborts, compiles or deletes code, a card here asks you. Several at once come as one card with each ticked: untick any you don't want, then **Allow ticked**. Nothing is ever committed for it automatically, even with auto-commit on.",
    "- **Using the assistant may commit, abort, or compile or delete code without a warning.** Jasper sees these only when the code the assistant runs says so. Code that calls one of your methods that commits, or builds the message name as it runs, can commit, publishing your uncommitted changes, or abort, throwing them away, or compile or delete methods and classes, without asking. The assistant is told to ask first, but Jasper can't make sure it does. Commit or abort your own work first if it matters.",
    '### Results in Jasper',
    "- With **Show results in Jasper (if possible)** ticked, lists open in the **Assistant Results** panel, one tab each, instead of in the chat. The **Clear Assistant Results** button in the panel's title bar closes them all. After you apply a proposal, it also shows what was created or changed in the GemStone Explorer; unticked, Jasper does not. Your GemStone Search is left alone.",
    '- To ask about rows of a list, select them (Ctrl+click or Shift+click for several; Cmd+click on a Mac) and press **Ask about this** beside the filter box, or right-click one. The chat opens with them named over the box; type your question without naming them. Right-click also offers **Copy name**, which copies a method as `Class>>selector`.',
    '- Every list and chart remembers the prompt that made it. Its **Prompt** button shows it in full, with **Copy**, and **Edit in Assistant**, which puts it back in this box to change and send again. A Workspace the assistant opens starts with the prompt as a comment.',
    '- A regular-expression search opens in GemStone Search instead.',
    '- A blue card under the answer names each list and its size.',
    '- On that card, **Show Answer As** shows the list another way: **List**, **By Class**, **By Hierarchy** (each class under its superclass), **Steps**, **Table**, **Bar Chart**, **Line Chart**, **Flame Graph**, **Timeline**, **Reference Graph**, **Path to Root**, **Highlights**, **Debugger Frames**, **Inspector**, **Test Explorer**, or **Text in Chat** to write it out here. The pressed button is the way its tab shows it now; click it to bring that tab up. **More…** offers the ways that fit it less well. When Jasper does not have what one needs (steps from a list of classes alone), it asks the assistant to do its best.',
    '- Lists, charts, the Explorer and example Workspaces change when the answer is finished, all at once. A regular-expression search shows straight away.',
    '- A class you ask to see opens in the GemStone Explorer with its definition.',
    '- New classes the assistant proposes appear once you apply them: one opens in the GemStone Explorer, with its methods listed in Assistant Results; several are listed in Assistant Results, each with its methods under it. Once every change is in, the proposed changes tab stays open with **Open Example**, which opens the example the assistant wrote in a Workspace, with a note at its top if Jasper found something wrong with it. An Apply that creates no class shows the class it moved in the Explorer, in its new dictionary and under its new class category, or else selects the first method it added or changed.',
    '- Ask about a hierarchy ("the hierarchy of Collection", "the superclasses of Dictionary") and it opens as a tree in Assistant Results, each class under its superclass, from Object down.',
    '- Ask for data with several things to compare ("instances per class", "who is logged in") and it opens as a table in Assistant Results. Click a heading to sort by it; a second click sorts the other way. Ask to compare sizes ("chart the instances per class") and it opens as a bar chart in an editor tab of its own: hover a bar for its numbers, click it to open its class, click a legend entry to hide that part, and switch between columns and bars, stacked, side by side and 100% above it. Ask how something changes ("time Set>>add: at sizes from 1,000 to 100,000", "sample the sessions every second for 20 seconds") and it opens as a line chart: hover for the values at a point, and switch on Log scale for numbers that grow fast. Ask how long something takes, how fast it is or why it is slow ("how long does adding 100,000 strings to a Set take?") and the assistant profiles it, opening a flame graph: each method as wide as its share of the time, under what called it. Click a method to zoom into it, double-click to open it. Ask what happened when ("watch the locks for 20 seconds", "time each step of this and show it as a timeline") and it opens as a timeline: a lane for each session or step, each event a bar from its start to its end showing how long it took, or a diamond for a moment. Hover an event for its times and details; click one that names a class or method to open it. Drag across the timeline to zoom into a stretch of time, and double-click or press **Show all** to zoom back out; drag the edge of the names column to widen it.',
    '- On any chart, right-click a bar, frame, event or method box for **Copy name** or **Ask about this**, and save the chart with **Save PNG** or **Save SVG**.',
    '- Ask how something works, and the assistant lists the methods to read, in order, in Assistant Results, each with a note on its part. A card under the first step explains it; **Next** and **Back** walk the steps, **Open** opens one in an editor, and **Ask about this** brings you back here to ask about that step; asking how it works as a whole also brings a new trail into it.',
    '- Ask about call chains ("what calls OrderLine>>price?", "how does commit reach the transaction log?") and they open as a call graph in an editor tab: a box for each method, an arrow from each caller to what it calls. Hover a box or an arrow for its note; click a box to open the method. Drag the graph to move it around when it is bigger than the tab, zoom with **-**, **Fit** and **+** above it (or Ctrl and the mouse wheel, or type a zoom level), and switch between **Left to right** and **Top down**. A dashed arrow is a call Jasper could not find in the caller\'s code.',
    "- Ask to be walked through what happens (\"walk me through an order, from receiving it to its payment\") and the steps open as a sequence diagram in an editor tab: a column for each class, and a numbered arrow for each step, in order, from the class that sends the message to the class whose method runs, labelled with what happens and, under it, the method. Classes of one dictionary sit under its name when the story crosses dictionaries, its exception classes on the right. The same steps are listed in Assistant Results: click an arrow to go to its step there, whose source shows beside it, and picking a step lights its arrow; open the method from the step. Click a column's head to open its class. Hover an arrow for its note. Boxes mark steps that repeat (**loop**), branch (**alt**, a dotted line between branches), happen only sometimes (**opt**) or end the story early (**break**, drawn in red), each with its condition and the method that holds it (click the method or the tag to go to the step where that method runs; hover a box's tag for what it means); a red arrow back shows what a step answers, where that matters, and every step inside a loop is drawn as a fan of arrows (a loop of a single step has only the fan, no box). A band marks where the story waits, and a dashed arrow is a send Jasper could not find in the caller's code.",
    '- Ask for a class diagram ("draw the warehouse classes", "how do these new classes fit together?") and it opens in an editor tab: a box for each class, with lines for what it inherits from, holds and uses. It draws classes the assistant has proposed before you apply them, marked **new** or **changed**; click one to see its changes. The **Class Diagram** button on a tab of proposed changes draws them too.',
    "- In any diagram the Assistant opens, click **Ask** (or press ?) to ask a question about it without leaving it, or select some text and click **Ask about this**. The answer shows as text in a small pop-up; its **Move to chat** arrow brings the question and answer here, and your next question follows on from them. **Ask about this** in Assistant Results opens the pop-up too. Selecting text in GemStone Search or Assistant Results offers the same chip; each method card has its own **Ask** for the method as a whole. In a method's editor, **Ask the Assistant about this method** over its first line asks about all of it, and with code selected the light bulb or right-click menu asks about the selection; the answer shows in the editor.",
    '- Ask to see methods side by side ("lay out the methods that price an order", "what would I touch to add a discount?") and they open as cards on a canvas in an editor tab, each with its code and a note, numbered in reading order with card 1 marked **Start here**, a colour for each class, and a line for each send between them, labelled where it arrives. A key above the cards says how many methods and classes are shown and what each kind of line means. Click a message in a card\'s code to open the method it runs as a new card beside it, numbered next, with a line from where you clicked, so the path you read stays on screen; when several methods implement it, pick one from the list. Click a line to mark both its ends, the message it leaves from and the card it reaches, and to bring the end out of sight into view. Click a card\'s name to mark, in every card that sends to it, the messages that do, each scrolled into view, with their lines picked out; click it again or press Escape to clear. Drag a card by its title, resize it by its bottom-right corner, drag the background to move around, and zoom with Ctrl and the mouse wheel or the toolbar. **Open** opens a card\'s method in an editor; **x** takes the card away.',
    '- Ask where something happens ("where do orders get saved?", "where does a commit get logged?") and the answer opens as a sequence diagram of the steps that lead there, opened on the step where it happens, its number ringed and the rest faded a little (pointing at any of it brings it back to full strength), with the same steps in Assistant Results and the code beside them. The three move together: **Next** and **Back** above the diagram, a click on an arrow, or a step picked in the list all go to the same step. **Show all** lights every step. Asked where data lives, or which class does a job, the answer is a class diagram or call graph with a tour of the boxes that answer it instead.',
    '- On a call graph or class diagram, **Colour by** picks out methods by what Jasper reads from the stone: **Times changed** (versions in the method history), **No senders**, or **Length in lines**. A box is shaded the more it has, a class by its highest method, with a key under the graph; hover a box for its value. Ask "which of these change most?" or "what\'s dead here?" and the assistant opens the diagram already coloured.',
    '- Ask for new classes, a fix, a change to your code or a deletion ("create a class for order lines", "fix the rounding in Order>>total", "delete OrderLine") and the assistant proposes it rather than compiling it, even when you ask it to make the change: an editor tab lists each new, changed or deleted method, class definition and class comment, and each deleted class, with its diff. Click a change to see its diff or its name to open it, untick what you do not want and press **Apply**, or press **Open diff in new tab** on one to edit it in the diff editor and apply it from the ' +
      JasperSymbols.done +
      ' in its title bar. Nothing is compiled until you apply it, and you commit as usual. A changed class definition brings its methods with it to the new version of the class. One Undo takes back everything one Apply did. The tab closes once everything in it is applied; after a partial Apply it stays, for the rest. **By class** lists each class with its own changes, folded. A model too big to send at once comes in parts, all in one tab with one Apply; **By functionality** lists them that way, and the tab says so if a part did not come.',
    '- Ask to move a class to another dictionary or class category ("move OrderLine to Sales") and the move opens the same way, as the class definition before and after, for you to apply. The class keeps its methods and instances.',
    '- Ask where in a method something happens ("show me the code in testAddAll that adds to the collection") and the method opens with that code outlined, its note at the end of the line and on hover. Its tab is marked ' +
      JasperSymbols.assistantHighlightedTab +
      ", and a line above the method says what the highlights show. **Next**, **Previous** and **Clear** there, or the buttons in the editor's title bar, step through them and clear them; editing the method clears them too. Something wrong that the assistant has no fix for also gets a squiggle and a row in the **Problems** panel.",
    '- When your code stops in the Debugger, ask why ("why did this stop?", "where did the nil come from?"). The assistant reads the stack and marks the frames that explain it, each with a ' +
      JasperSymbols.assistantMarkedFrame +
      ' and a note under it. **Next**, above the stack, walks them. The marks are its opinion and can be wrong: **Clear** takes them all away, and right-click a frame for **Dismiss Assistant Mark**. They also go when you step or resume; until then, **Debugger Frames** on the card marks them again.',
    '- Ask to rename a method, an instance variable, a class variable or a class, to change a method\'s arguments, to push or move methods, to add, remove or move an instance variable, to extract a superclass, or to split a class ("rename OrderLine>>total to sum", "add a currency: argument to Order>>total", "push OrderLine>>tax up", "split the address fields out of Person into Address") and Jasper opens its own refactoring, as the Explorer does, with the assistant\'s choices filled in. A rename or a signature change opens with the assistant\'s choice and the scope it chose, and why; change either, then preview. You see every change before you apply it; the assistant never applies a refactoring itself. Refactoring needs Jasper\'s server support installed in the stone.',
    '- Ask to run tests ("run the OrderTest tests", "do the tests for Order pass?") and they run in the **Test Explorer**, the Testing view, which comes up on the first failure when the answer is finished. Each test there shows as passed, failed or errored, with its message, and you can run or debug it again; the assistant explains the failures. **Table** and **Text in Chat** on its card list every test with its result. Ask to debug a failing test ("debug the first failing test") and it opens in the **Debugger**, stopped where it fails, with the frames that explain it marked.',
    '- Ask to undo what was just done ("undo that") and Jasper undoes the newest change in your session as its own Undo does: a refactoring shows what it reverses for you to apply, anything else asks you first.',
    '- Ask about one object ("what is in UserGlobals at: #Config?", "show me the first order") and it opens in the Inspector you chose in Jasper\'s settings, where you can click into its slots and elements. **Text in Chat** and **Table** on its card list what it holds.',
    "- Ask what points at an object (\"what refers to the Config global?\") and the assistant scans the repository and opens a reference graph in an editor tab: a box for each class whose objects point at it, in alphabetical order, with how many, and an arrow to the object. Click anywhere on a box to inspect it: a class's box opens the inspector on its objects that point at it, and the object's box on the object. Clicking it again brings that inspector back rather than opening another. Right-click a class's box for **Inspect Class** or **Browse Class**. The scan aborts the session, so it runs only when you have nothing uncommitted; otherwise the assistant asks you to commit or abort first.",
    '- Ask why an object is alive ("why is this order not garbage collected?") and the assistant finds one path from a root, such as Globals or a user profile, down to it, and opens it as a graph in an editor tab: a box for each object on the way, naming the slot that holds the next. A path of 6 or more steps shows the 2 at each end, with the middle folded into one box; click it to show them, and right-click a step to fold it again. Click any box to inspect its object. Like the reference scan, it runs only when you have nothing uncommitted.',
    '- A method written like `Class>>selector` in an answer is a link: click it to open the method. After creating a class, the assistant lists where to start reading it.',
    '- After creating classes, the assistant also opens a new Workspace with a short example of using them. Put the cursor on an expression and Display It or Inspect It to see what it answers. Jasper compiles the example first, without running it, so it will not hold a typo or a message nothing implements. It cannot tell what an expression does when run, so read each one before running it.',
    '- Ask how a method changed or who changed it ("how has OrderLine>>total changed?") and it opens in the **Method History** panel: each version recorded in this stone, when and by whom, a diff against the current one, and Restore.',
    '- Ask about stone or gem settings ("what are the cache settings?") and the **Session Configuration** panel opens, filtered to those parameters, with what each is for and, where allowed, a way to change it.',
    '- A method list stops at the `gemstone.omniSearch.maxServerScan` setting; the answer says when more match.',
    '- Untick the box to get every answer as text in the chat.',
    '### If it cannot reach GemStone',
    "- The assistant works on the session selected in this window, named in the line at the top, even when another window serves Jasper's MCP server to other Claude clients. With no session logged in, that line says so: log in, then ask.",
  ].join('\n');

  function escapeHtml(s) {
    return String(s).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  }

  // Deliberately small: fenced code, inline code, bold, headings, bullet lists and tables.
  // Everything is escaped first, so model output can never inject markup.
  function renderMarkdown(text) {
    const parts = String(text).split(/```[^\n]*\n?/);
    return parts
      .map((part, i) => {
        if (i % 2 === 1) {
          return '<pre><code>' + escapeHtml(part.replace(/\n$/, '')) + '</code></pre>';
        }
        return renderProse(part);
      })
      .join('');
  }

  // `Class>>selector` or `Class class>>selector` in a code span, after escaping (so `>>` is `&gt;&gt;`).
  const METHOD_REF = /^([A-Za-z_]\w*)( class)?&gt;&gt;(\S+)$/;

  function renderInline(s) {
    return escapeHtml(s)
      .replace(/`([^`]+)`/g, (whole, code) => {
        const m = METHOD_REF.exec(code);
        return m
          ? '<code class="mlink" title="Open this method" data-class="' +
              m[1] +
              '" data-meta="' +
              (m[2] ? '1' : '0') +
              '" data-selector="' +
              m[3] +
              '">' +
              code +
              '</code>'
          : '<code>' + code + '</code>';
      })
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  }

  /** A markdown table row's cells. A backslash escapes the `|` or `\\` after it, as in Markdown;
   *  before anything else it is an ordinary character. */
  function tableCells(line) {
    const cells = [];
    let cell = '';
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '\\' && (line[i + 1] === '|' || line[i + 1] === '\\')) {
        cell += line[++i];
      } else if (ch === '|') {
        cells.push(cell);
        cell = '';
      } else {
        cell += ch;
      }
    }
    cells.push(cell);
    // The row's own leading and trailing bars leave an empty cell at each end.
    return cells.slice(1, -1).map((c) => c.trim());
  }

  function renderTable(lines) {
    const rows = lines.filter((l) => !/^\|[\s:|-]+\|$/.test(l));
    const [head, ...body] = rows.map(tableCells);
    const cells = (tag, row) =>
      row.map((c) => '<' + tag + '>' + renderInline(c) + '</' + tag + '>');
    return (
      '<table><thead><tr>' +
      cells('th', head).join('') +
      '</tr></thead><tbody>' +
      body.map((r) => '<tr>' + cells('td', r).join('') + '</tr>').join('') +
      '</tbody></table>'
    );
  }

  function renderProse(text) {
    const out = [];
    let list = null;
    let table = null;
    for (const raw of text.split('\n')) {
      const line = raw.trimEnd();
      if (/^\|.*\|$/.test(line.trim())) {
        if (list) {
          out.push('<ul>' + list.join('') + '</ul>');
          list = null;
        }
        (table = table || []).push(line.trim());
        continue;
      }
      if (table) {
        out.push(renderTable(table));
        table = null;
      }
      const item = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line);
      if (item) {
        if (!list) {
          list = [];
        }
        list.push('<li>' + renderInline(item[1]) + '</li>');
        continue;
      }
      if (list) {
        out.push('<ul>' + list.join('') + '</ul>');
        list = null;
      }
      const heading = /^#{1,6}\s+(.*)$/.exec(line);
      if (heading) {
        out.push('<p><strong>' + renderInline(heading[1]) + '</strong></p>');
      } else if (line) {
        out.push('<p>' + renderInline(line) + '</p>');
      }
    }
    if (list) {
      out.push('<ul>' + list.join('') + '</ul>');
    }
    if (table) out.push(renderTable(table));
    return out.join('');
  }

  function toolResultText(content) {
    if (typeof content === 'string') {
      return content;
    }
    if (Array.isArray(content)) {
      return content.map((c) => (c && c.type === 'text' ? c.text : JSON.stringify(c))).join('\n');
    }
    return JSON.stringify(content, null, 2);
  }

  function init(doc, vscode) {
    const log = doc.getElementById('log');
    const status = doc.getElementById('status');
    const form = doc.getElementById('composer');
    const input = doc.getElementById('input');
    const sendBtn = doc.getElementById('send');
    const stopBtn = doc.getElementById('stop');
    const newBtn = doc.getElementById('newConversation');
    const guiUpdates = doc.getElementById('guiUpdates');
    const savePrompts = doc.getElementById('savePrompts');
    const clearHistory = doc.getElementById('clearHistory');
    const about = doc.getElementById('about');
    const aboutLabel = doc.getElementById('aboutLabel');
    const aboutClear = doc.getElementById('aboutClear');

    const working = doc.getElementById('working');
    const workingLabel = doc.getElementById('workingLabel');
    const workingTime = doc.getElementById('workingTime');

    const toolCards = new Map();
    // The extension's formats for each kind of answer (answerFormats.ts), sent when the page opens.
    let formatMenu = {};
    // The cards of the answer in progress, moved under its text when it ends.
    let answerCards = [];
    // The panel's own state outlives a hidden panel, and VS Code keeps it for a tab it restores;
    // the first promptHistory drops that unless Save my prompts is ticked, so the box decides
    // what survives a restart. Ticked, the extension keeps them on disk and sends them back.
    // Unticked, Up still has the prompts of the conversation the panel shows again, which is
    // kept anyway; but not after Clear history, which would otherwise bring them straight back.
    const HISTORY_LIMIT = 200;
    const state = vscode.getState() || {};
    const history = (state.history || []).slice();
    let historyCleared = !!state.cleared;
    let historyChecked = false;
    let historyIndex = history.length;
    const setHistory = (prompts) => {
      history.splice(0, history.length, ...prompts.slice(-HISTORY_LIMIT));
      historyIndex = history.length;
      vscode.setState({ history: history.slice(), cleared: historyCleared });
    };
    const promptsIn = (log) =>
      log
        .filter((m) => m.command === 'user')
        .map((m) => m.text)
        .filter((text, i, all) => text !== all[i - 1]);
    let draft = '';
    let live = null;
    let busy = false;
    // Whether a Claude Code process is up: the first message of a conversation, or the first
    // after Stop, waits several seconds for it to start and connect to Jasper's tools.
    let started = false;
    let startedAt = 0;
    let timer = null;

    function setActivity(label) {
      workingLabel.textContent = label;
    }

    function setBusy(value) {
      busy = value;
      sendBtn.disabled = value;
      stopBtn.hidden = !value;
      working.hidden = !value;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (value) {
        startedAt = Date.now();
        workingTime.textContent = '0s';
        timer = setInterval(() => {
          workingTime.textContent = Math.round((Date.now() - startedAt) / 1000) + 's';
        }, 1000);
      }
    }

    function scrollToEnd() {
      log.scrollTop = log.scrollHeight;
    }

    function append(className, html) {
      const el = doc.createElement('div');
      el.className = 'msg ' + className;
      el.innerHTML = html;
      log.appendChild(el);
      scrollToEnd();
      return el;
    }

    /** A message the user sent, under what it asked about (Ask about this), if anything. */
    function appendUser(text, aboutText) {
      append(
        'user',
        (aboutText ? '<div class="about-line">About: ' + escapeHtml(aboutText) + '</div>' : '') +
          escapeHtml(text),
      );
    }

    /** Show what the next question is about over the input, or nothing for null. */
    // The box's own hint, and the one it gives while a question will go with what About names.
    const askHint = input.placeholder;
    const ABOUT_HINT =
      'Type your question about what About names above. The assistant is told what it is, ' +
      "so you needn't name it.";

    function showAbout(label) {
      if (!about) return;
      about.hidden = !label;
      aboutLabel.textContent = label || '';
      input.placeholder = label ? ABOUT_HINT : askHint;
    }

    function dropLive() {
      if (live) {
        live.el.remove();
        live = null;
      }
    }

    function addToolCard(block) {
      const name = String(block.name || '').replace(TOOL_PREFIX, '');
      setActivity('Running ' + name + '…');
      const args = JSON.stringify(block.input || {});
      const card = doc.createElement('details');
      card.className = 'tool';
      card.innerHTML =
        '<summary><span class="state"></span><span class="name">' +
        escapeHtml(name) +
        '</span><span class="args">' +
        escapeHtml(args) +
        '</span></summary>' +
        '<div class="body"><div class="label">Input</div><pre>' +
        escapeHtml(JSON.stringify(block.input || {}, null, 2)) +
        '</pre><div class="label">Result</div><pre class="result">Running…</pre></div>';
      card.dataset.tool = name;
      card.dataset.input = JSON.stringify(block.input || {});
      log.appendChild(card);
      toolCards.set(block.id, card);
      scrollToEnd();
    }

    /** A request to allow actions that commit, abort or delete. Several come as one card, each
     *  ticked, so the user can untick the ones to refuse. */
    function addApproval(msg) {
      const items = msg.items || [];
      const many = items.length > 1;
      const card = doc.createElement('div');
      card.className = 'msg approval';
      card.dataset.approval = msg.id;
      card.innerHTML =
        '<div class="approval-title">' +
        (many
          ? 'The assistant asks to do these. Untick any you don\u2019t want:'
          : 'The assistant asks to:') +
        '</div><ul' +
        (many ? ' class="choices"' : '') +
        '>' +
        items
          .map(
            (item, i) =>
              '<li><label>' +
              (many ? '<input type="checkbox" checked data-i="' + i + '"> ' : '') +
              escapeHtml(item.summary) +
              '</label>' +
              (item.code ? '<pre>' + escapeHtml(item.code) + '</pre>' : '') +
              '</li>',
          )
          .join('') +
        '</ul><div class="approval-buttons"><button class="allow">' +
        (many ? 'Allow ticked' : 'Allow') +
        '</button><button class="deny secondary">' +
        (many ? 'Allow none' : 'Don\u2019t allow') +
        '</button></div>';
      const answer = (allow) => {
        const allowed = items.map((_, i) => {
          const box = card.querySelector('input[data-i="' + i + '"]');
          return allow && (box ? box.checked : true);
        });
        card.querySelectorAll('button, input').forEach((el) => (el.disabled = true));
        vscode.postMessage({ command: 'approvalAnswer', id: msg.id, allowed });
      };
      card.querySelector('.allow').addEventListener('click', () => answer(true));
      card.querySelector('.deny').addEventListener('click', () => answer(false));
      log.appendChild(card);
      setActivity('Waiting for your approval…');
      scrollToEnd();
    }

    /** How to fix a missing Claude Code, in place of an earlier card; gone once it is found. */
    function showClaudeStatus(msg) {
      const card = log.querySelector('.msg.claude-missing');
      if (msg.found) {
        // The panel says which one it found, in a line of its own that the log keeps.
        if (card) card.remove();
        return;
      }
      started = false;
      dropLive();
      setBusy(false);
      const fresh = card || doc.createElement('div');
      fresh.className = 'msg claude-missing';
      fresh.innerHTML =
        '<div class="claude-title">Jasper can\u2019t find Claude Code.</div>' +
        (msg.setting
          ? '<p>The <code>jasper.assistant.claudePath</code> setting names ' +
            escapeHtml(msg.setting) +
            ', which isn\u2019t a program Jasper can run. Change the setting, or clear it to let Jasper look for Claude Code.</p>'
          : '<p>The assistant runs Claude Code. Jasper looked on the PATH VS Code was started with, then in ' +
            (msg.folders || []).map((f) => '<code>' + escapeHtml(f) + '</code>').join(', ') +
            (msg.askedShell
              ? ', then asked the shell your terminal runs where <code>claude</code> is'
              : '') +
            ', then in the Claude Code VS Code extension. Install Claude Code, or set <code>jasper.assistant.claudePath</code> to the <code>claude</code> program you have.</p>') +
        (msg.shellTimeoutSeconds
          ? '<p>The shell didn\u2019t answer: its start-up files (such as <code>~/.zshrc</code> or <code>~/.bash_profile</code>) ran for more than ' +
            escapeHtml(String(msg.shellTimeoutSeconds)) +
            ' seconds, so Jasper stopped waiting. Speed them up and press Try Again, or set <code>jasper.assistant.claudePath</code>.</p>'
          : '') +
        '<div class="claude-buttons">' +
        '<button data-action="install">Install Claude Code</button>' +
        '<button data-action="choose" class="secondary">Choose the Program\u2026</button>' +
        '<button data-action="openSetting" class="secondary">Open Setting</button>' +
        '<button data-action="retry" class="secondary">Try Again</button>' +
        '</div>';
      fresh
        .querySelectorAll('button')
        .forEach((button) =>
          button.addEventListener('click', () =>
            vscode.postMessage({ command: 'claudeAction', action: button.dataset.action }),
          ),
        );
      if (!card) log.appendChild(fresh);
      scrollToEnd();
    }

    /** What the user allowed, in place of the request's card (or alone, replaying the log). */
    function showApprovalAnswer(msg) {
      let card = Array.from(log.querySelectorAll('.msg.approval')).find(
        (el) => el.dataset.approval === msg.id,
      );
      if (!card) {
        card = doc.createElement('div');
        card.className = 'msg approval';
        card.dataset.approval = msg.id;
        log.appendChild(card);
      }
      card.classList.add('answered');
      card.innerHTML =
        '<div class="approval-title">' +
        (msg.closed ? 'Not answered, so nothing was allowed:' : 'You answered:') +
        '</div><ul>' +
        (msg.items || [])
          .map(
            (item, i) =>
              '<li class="' +
              (msg.allowed[i] ? 'allowed' : 'not-allowed') +
              '">' +
              (msg.allowed[i] ? 'Allowed: ' : 'Not allowed: ') +
              escapeHtml(item.summary) +
              '</li>',
          )
          .join('') +
        '</ul>';
    }

    function addGuiResult(card, text) {
      const input = JSON.parse(card.dataset.input || '{}');
      const banner = doc.createElement('div');
      banner.className = 'gui-result';
      const kind = ANSWER_KIND[card.dataset.tool] && ANSWER_KIND[card.dataset.tool](input);
      const menu = kind && formatMenu[kind];
      const named = ANSWER_TITLE[card.dataset.tool];
      const title = input.title || (named && named(input));
      // A history or a configuration that found nothing is told as such, and offers no formats;
      // so does a tool that stored nothing to show again, or a test run that ran none.
      const found =
        (!named || /\d+ (versions?|parameters?)/.test(text)) &&
        !/nothing was (shown|highlighted|marked)|^no tests ran/i.test(text);
      if (menu && title && found) {
        // "Will show 40 classes… when your answer is finished" stops being true once it is, so the
        // card names the list and its size instead.
        const count =
          /(\d+) (classes|methods|steps|rows|samples|places|frames?|versions?|parameters?|tests?)/.exec(
            text,
          );
        banner.classList.add('answer-card');
        banner.innerHTML =
          '<span>' +
          JasperSymbols.assistantResult +
          '</span><span class="headline">' +
          escapeHtml(title) +
          '</span>' +
          (count ? '<span class="count">' + escapeHtml(count[0]) + '</span>' : '');
        banner.title = text;
        banner.appendChild(showAsButtons(title, menu));
      } else {
        const reveal = REVEAL_BUTTON[card.dataset.tool];
        // A result can go on to list what it opened (a method's versions); the card names it.
        banner.innerHTML =
          '<span>' +
          JasperSymbols.assistantResult +
          '</span><span class="headline">' +
          escapeHtml(text.split('\n')[0]) +
          '</span>' +
          (reveal ? '<button type="button">' + reveal.label + '</button>' : '') +
          (input.pattern
            ? '<span class="pattern">Pattern: <code>' + escapeHtml(input.pattern) + '</code></span>'
            : '');
        if (reveal) {
          banner
            .querySelector('button')
            .addEventListener('click', () => vscode.postMessage({ command: reveal.command }));
        }
      }
      // The parts of one proposal share a tab, so they share a card: the last one's.
      if (input.part) {
        answerCards = answerCards.filter((each) => {
          if (each.dataset.parts !== title) return true;
          each.remove();
          return false;
        });
        banner.dataset.parts = title;
      }
      card.after(banner);
      answerCards.push(banner);
      scrollToEnd();
    }

    /** Move the cards of the answer just finished under its text, where the reader ends up. */
    function cardsToEnd() {
      answerCards.forEach((banner) => log.appendChild(banner));
      answerCards = [];
      scrollToEnd();
    }

    /** Show Answer As: a button for each format that fits the answer, the one its tab shows
     *  pressed; More… offers the rest. Clicking the pressed one brings up the tab. */
    function showAsButtons(title, menu) {
      const row = doc.createElement('div');
      row.className = 'show-as';
      row.dataset.title = title;
      row.appendChild(doc.createTextNode('Show Answer As:'));
      row.moreFormats = menu.more;
      menu.suggested.forEach((f, i) => {
        row.appendChild(formatButton(title, f, i === 0));
      });
      if (menu.more.length) {
        const more = doc.createElement('button');
        more.type = 'button';
        more.className = 'more';
        more.textContent = 'More…';
        more.addEventListener('click', () => vscode.postMessage({ command: 'showAsMore', title }));
        row.appendChild(more);
      }
      markTitles(row);
      return row;
    }

    function formatButton(title, f, pressed) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = f.label;
      b.dataset.format = f.id;
      b.dataset.use = f.use || '';
      b.setAttribute('aria-pressed', pressed ? 'true' : 'false');
      b.addEventListener('click', () =>
        vscode.postMessage(
          b.getAttribute('aria-pressed') === 'true'
            ? { command: 'revealResults', title, format: f.id }
            : { command: 'showAs', title, format: f.id },
        ),
      );
      return b;
    }

    /** On hover, what each button does and what its format is good for: the pressed one brings
     *  up the tab showing it. */
    function markTitles(row) {
      row.querySelectorAll('button[data-format]').forEach((b) => {
        const does =
          b.getAttribute('aria-pressed') === 'true'
            ? 'Shown as ' + b.textContent + ': click to bring it up.'
            : 'Show it as ' + b.textContent + '.';
        b.title = b.dataset.use ? does + '\n' + b.dataset.use : does;
      });
    }

    /** Press the button of the format an answer's tab now shows. Text in Chat leaves the tab as it
     *  was, so its button is never left pressed. */
    function markShownAs(title, format) {
      if (format === 'text') return;
      log.querySelectorAll('.show-as').forEach((row) => {
        if (row.dataset.title !== title) return;
        // A format picked from More… gets a button of its own while it shows, so the card still
        // says which format its tab is in.
        row.querySelectorAll('button.from-more').forEach((b) => {
          if (b.dataset.format !== format) b.remove();
        });
        const picked = (row.moreFormats || []).find((f) => f.id === format);
        if (picked && !row.querySelector('button[data-format="' + format + '"]')) {
          const b = formatButton(title, picked, true);
          b.classList.add('from-more');
          row.insertBefore(b, row.querySelector('button.more'));
        }
        row.querySelectorAll('button[data-format]').forEach((b) => {
          b.setAttribute('aria-pressed', b.dataset.format === format ? 'true' : 'false');
        });
        markTitles(row);
      });
    }

    function onToolResult(block) {
      const card = toolCards.get(block.tool_use_id);
      if (!card) {
        return;
      }
      card.classList.add(block.is_error ? 'failed' : 'done');
      setActivity('Thinking…');
      const text = toolResultText(block.content);
      card.querySelector('.result').textContent = text;
      if (!block.is_error && GUI_TOOLS.has(card.dataset.tool)) {
        addGuiResult(card, text);
      }
    }

    function onStreamEvent(ev) {
      if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') {
        if (!live) {
          live = { el: append('assistant', ''), text: '' };
        }
        live.text += ev.delta.text;
        setActivity('Writing…');
        live.el.innerHTML = renderMarkdown(live.text);
        scrollToEnd();
      }
    }

    function onEvent(event) {
      switch (event.type) {
        case 'system':
          if (event.subtype === 'init') {
            started = true;
            setActivity('Thinking…');
            const jasper = (event.mcp_servers || []).find((m) => m.name === 'jasper');
            if (!jasper || jasper.status !== 'connected') {
              append(
                'error',
                escapeHtml(
                  "Jasper's tools did not connect (" +
                    (jasper ? jasper.status : 'not configured') +
                    '), so answers will not come from your GemStone session.',
                ),
              );
            }
          }
          return;
        case 'stream_event':
          onStreamEvent(event.event || {});
          return;
        case 'assistant': {
          dropLive();
          for (const block of (event.message && event.message.content) || []) {
            if (block.type === 'text' && block.text) {
              append('assistant', renderMarkdown(block.text));
            } else if (block.type === 'tool_use') {
              addToolCard(block);
            }
          }
          return;
        }
        case 'user': {
          const content = (event.message && event.message.content) || [];
          if (Array.isArray(content)) {
            content.filter((b) => b.type === 'tool_result').forEach(onToolResult);
          }
          return;
        }
        case 'result': {
          dropLive();
          setBusy(false);
          cardsToEnd();
          if (event.is_error || event.subtype !== 'success') {
            append('error', escapeHtml(event.result || event.subtype || 'The request failed.'));
          }
          const secs = event.duration_ms ? (event.duration_ms / 1000).toFixed(1) + 's' : '';
          const cost =
            typeof event.total_cost_usd === 'number'
              ? ' · $' + event.total_cost_usd.toFixed(4)
              : '';
          if (secs) {
            append('meta', escapeHtml(secs + cost));
          }
          return;
        }
      }
    }

    function showToolSession(session) {
      status.hidden = false;
      if (!session) {
        status.className = 'status alert';
        status.textContent =
          'No GemStone session is logged in, so the assistant cannot reach your code. Log in, then ask.';
        return;
      }
      status.className = 'status ok';
      status.textContent = 'Tools act on: ' + session;
    }

    function send() {
      const text = input.value.trim();
      if (!text || busy) {
        return;
      }
      if (text === '/help') {
        input.value = '';
        append('assistant', renderMarkdown(HELP_TEXT));
        return;
      }
      // What a Claude Code user types to start over; in headless mode Claude Code ignores it.
      if (text === '/clear' || text === '/new') {
        input.value = '';
        vscode.postMessage({ command: 'newConversation' });
        return;
      }
      appendUser(text, about && !about.hidden ? aboutLabel.textContent : undefined);
      showAbout(null);
      if (history[history.length - 1] !== text) setHistory(history.concat(text));
      historyIndex = history.length;
      if (savePrompts && savePrompts.checked) {
        vscode.postMessage({ command: 'savePrompts', prompts: history.slice() });
      }
      input.value = '';
      setBusy(true);
      setActivity(started ? 'Thinking…' : 'Starting Claude Code…');
      vscode.postMessage({ command: 'send', text });
    }

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      send();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        send();
        return;
      }
      // Up on the first line and Down on the last recall earlier messages, as in a terminal;
      // elsewhere they move the caret through a multi-line message.
      const before = input.value.slice(0, input.selectionStart);
      const after = input.value.slice(input.selectionEnd);
      if (e.key === 'ArrowUp' && !before.includes('\n') && historyIndex > 0) {
        e.preventDefault();
        if (historyIndex === history.length) draft = input.value;
        historyIndex--;
        input.value = history[historyIndex];
      } else if (e.key === 'ArrowDown' && !after.includes('\n') && historyIndex < history.length) {
        e.preventDefault();
        historyIndex++;
        input.value = historyIndex === history.length ? draft : history[historyIndex];
      }
    });
    log.addEventListener('click', (e) => {
      const ref = e.target.closest && e.target.closest('.mlink');
      if (!ref) return;
      vscode.postMessage({
        command: 'openMethod',
        className: ref.dataset.class,
        isMeta: ref.dataset.meta === '1',
        selector: ref.dataset.selector,
      });
    });
    stopBtn.addEventListener('click', () => vscode.postMessage({ command: 'stop' }));
    newBtn.addEventListener('click', () => vscode.postMessage({ command: 'newConversation' }));
    if (aboutClear) {
      aboutClear.addEventListener('click', () => {
        showAbout(null);
        vscode.postMessage({ command: 'clearAbout' });
        input.focus();
      });
    }
    guiUpdates.addEventListener('change', () =>
      vscode.postMessage({ command: 'setGuiUpdates', on: guiUpdates.checked }),
    );
    if (savePrompts) {
      // Unticked until the extension says the user agreed to its warning.
      savePrompts.addEventListener('change', () => {
        const on = savePrompts.checked;
        savePrompts.checked = false;
        vscode.postMessage({ command: 'setSavePrompts', on, prompts: history.slice() });
      });
    }
    if (clearHistory) {
      clearHistory.addEventListener('click', () => {
        historyCleared = true;
        setHistory([]);
        vscode.postMessage({ command: 'clearPromptHistory' });
        input.focus();
      });
    }

    window.addEventListener('message', (e) => onMessage(e.data || {}));

    function onMessage(msg) {
      switch (msg.command) {
        case 'replay':
          // A reopened panel: show the conversation so far. Its answer, if one was running, ended
          // when the panel closed.
          log.innerHTML = '';
          toolCards.clear();
          answerCards = [];
          (msg.log || []).forEach(onMessage);
          if (history.length === 0 && !historyCleared) setHistory(promptsIn(msg.log || []));
          dropLive();
          setBusy(false);
          return;
        case 'user':
          appendUser(msg.text, msg.about);
          return;
        case 'carried':
          append(
            'user',
            '<div class="about-line">Asked in: ' +
              escapeHtml(msg.about) +
              '</div>' +
              escapeHtml(msg.question),
          );
          append('assistant', renderMarkdown(msg.answer || '(no answer yet)'));
          return;
        case 'about':
          showAbout(msg.label);
          if (msg.label) input.focus();
          return;
        case 'event':
          onEvent(msg.event);
          return;
        case 'toolSession':
          showToolSession(msg.session);
          return;
        case 'guiUpdates':
          guiUpdates.checked = msg.on;
          return;
        case 'promptHistory':
          if (savePrompts) savePrompts.checked = !!msg.save;
          if (msg.prompts && msg.prompts.length > 0) setHistory(msg.prompts);
          else if (!msg.save && !historyChecked) setHistory([]);
          historyChecked = true;
          return;
        case 'answerFormats':
          formatMenu = msg.menu || {};
          return;
        case 'draft':
          input.value = msg.text;
          input.focus();
          input.setSelectionRange(input.value.length, input.value.length);
          return;
        case 'askFor':
          // Show Answer As in a format only the assistant can make: sent as though typed, unless
          // an answer is still running, when it waits in the box for Send.
          input.value = msg.text;
          send();
          return;
        case 'approval':
          addApproval(msg);
          return;
        case 'approvalAnswered':
          showApprovalAnswer(msg);
          return;
        case 'shownAs':
          markShownAs(msg.title, msg.format);
          return;
        case 'shown':
          append(
            'assistant shown',
            '<div class="shown-by">Shown by Jasper</div>' + renderMarkdown(msg.text),
          );
          return;
        case 'error':
          started = false;
          dropLive();
          setBusy(false);
          append('error', escapeHtml(msg.text));
          return;
        case 'claudeStatus':
          showClaudeStatus(msg);
          return;
        case 'claudeUsed':
        case 'note':
          append('meta', escapeHtml(msg.text));
          return;
        case 'stopped':
          started = false;
          dropLive();
          setBusy(false);
          cardsToEnd();
          append('meta', 'Stopped.');
          return;
        case 'cleared':
          started = false;
          dropLive();
          setBusy(false);
          toolCards.clear();
          answerCards = [];
          log.innerHTML = '';
          showAbout(null);
          return;
      }
    }
    // VS Code focuses the panel, not what is in it: put the cursor in the box whenever the panel
    // gets the focus (Ask about this, a click on its tab), so typing starts at once. Focusing the
    // box from a message alone is not enough, since the message can arrive before the panel has
    // the focus.
    doc.defaultView.addEventListener('focus', () => input.focus());
    input.focus();
  }

  window.JasperAssistantView = { init, renderMarkdown };
})();
