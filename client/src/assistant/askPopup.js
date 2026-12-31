// The Ask pop-up every diagram tab shares: a question to the Jasper Assistant, asked without
// leaving the diagram, its answer shown as text beside it. Select text in the diagram and an
// "Ask" chip offers to ask about it; the toolbar's Ask button, or `?`, asks about anything.
(function () {
  /**
   * @param {Document} doc
   * @param {{ postMessage(m: unknown): void }} vscode
   * @param {{ scope?: Element | null, context?: (node: Node | null) => object, button?: boolean }} [opts]
   *   `scope` is where a selection offers the chip; `context` adds what the page knows about the
   *   node the selection is in (a card's id, say) to the question it sends; `button: false` leaves
   *   out the toolbar's Ask button and the `?` key, for a page where `?` is typed.
   */
  function wire(doc, vscode, opts) {
    opts = opts || {};
    var win = doc.defaultView || window;
    var scope = opts.scope || doc.body;
    var nextId = 1;
    var asking = 0;
    var answer = '';
    var asked = '';
    var picked = { text: '', node: /** @type {Node | null} */ (null) };
    // Set when the pop-up was opened about something in particular (a card), not a selection.
    var about = /** @type {object | null} */ (null);
    var PLACEHOLDER = 'Ask about what you see here, then press Enter';
    // Off while the Jasper Assistant is: a message carrying `canAsk` says which. The `ask-off`
    // class on the body hides the Ask buttons, the page's own included.
    var enabled = true;

    function el(tag, cls, parent, text) {
      var e = doc.createElement(tag);
      if (cls) e.className = cls;
      if (text) e.textContent = text;
      if (parent) parent.appendChild(e);
      return e;
    }

    var toolbar = doc.getElementById('toolbar');
    var openButton = el('button', 'ask-open', null, 'Ask');
    openButton.type = 'button';
    openButton.title = 'Ask the Jasper Assistant a question about this diagram (?)';
    if (toolbar && opts.button !== false) toolbar.appendChild(openButton);

    var chip = el('button', 'ask-chip', doc.body, 'Ask about this');
    chip.type = 'button';
    chip.hidden = true;

    var pop = el('div', 'ask-pop', doc.body);
    pop.hidden = true;
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Ask the Jasper Assistant');
    var head = el('div', 'ask-head', pop);
    el('span', 'ask-heading', head, 'Ask the Assistant');
    var arrow = typeof JasperSymbols !== 'undefined' ? JasperSymbols.moveToChat + ' ' : '';
    var toChat = el('button', 'ask-chat', head, arrow + 'Move to chat');
    toChat.type = 'button';
    toChat.title =
      'Move this question and its answer to the Jasper Assistant tab, to ask more there';
    toChat.hidden = true;
    var close = el('button', 'ask-close', head, 'x');
    close.type = 'button';
    close.title = 'Close (Escape)';
    var box = /** @type {HTMLTextAreaElement} */ (el('textarea', 'ask-box', pop));
    box.rows = 2;
    box.placeholder = PLACEHOLDER;
    var row = el('div', 'ask-row', pop);
    var status = el('span', 'ask-status', row);
    var send = el('button', 'ask-send', row, 'Ask');
    send.type = 'button';
    var out = el('div', 'ask-answer', pop);
    out.hidden = true;

    /** The answer's text with `code` and **bold** marked, in paragraphs. */
    function render(text) {
      out.textContent = '';
      text
        .trim()
        .split(/\n\s*\n/)
        .forEach(function (para) {
          var p = el('p', null, out);
          para.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\n)/).forEach(function (part) {
            if (!part) return;
            if (part === '\n') p.appendChild(doc.createElement('br'));
            else if (part[0] === '`') el('code', null, p, part.slice(1, -1));
            else if (part.slice(0, 2) === '**') el('strong', null, p, part.slice(2, -2));
            else p.appendChild(doc.createTextNode(part));
          });
        });
      out.hidden = !text.trim();
    }

    function place(x, y) {
      var w = win.innerWidth || 800;
      var h = win.innerHeight || 600;
      pop.style.left = Math.max(8, Math.min(x, w - 440)) + 'px';
      pop.style.top = Math.max(8, Math.min(y, h - 240)) + 'px';
    }

    function show(question, x, y) {
      if (asking) vscode.postMessage({ command: 'quickStop' });
      asking = 0;
      box.placeholder = PLACEHOLDER;
      toChat.hidden = true;
      asked = '';
      answer = '';
      render('');
      status.textContent = '';
      send.textContent = 'Ask';
      chip.hidden = true;
      pop.hidden = false;
      place(x, y);
      box.value = question;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    }

    function hide() {
      if (asking) vscode.postMessage({ command: 'quickStop' });
      asking = 0;
      pop.hidden = true;
    }

    function ask() {
      var question = box.value.trim();
      if (!question) return;
      asking = nextId++;
      asked = question;
      answer = '';
      render('');
      toChat.hidden = false;
      status.textContent = 'Thinking...';
      send.textContent = 'Stop';
      var context = about || (opts.context ? opts.context(picked.node) : {});
      vscode.postMessage(
        Object.assign({}, context, {
          command: 'quickAsk',
          id: asking,
          question: question,
          selection: picked.text,
        }),
      );
    }

    function setEnabled(on) {
      enabled = on;
      doc.body.classList.toggle('ask-off', !on);
      if (on) return;
      chip.hidden = true;
      if (!pop.hidden) hide();
    }

    function stop() {
      vscode.postMessage({ command: 'quickStop' });
      asking = 0;
      status.textContent = 'Stopped.';
      send.textContent = 'Ask';
    }

    /** The text selected inside the diagram, and the node it starts in. */
    function selection() {
      var sel = win.getSelection ? win.getSelection() : null;
      if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
      var text = sel.toString().trim();
      var node = sel.anchorNode;
      if (!text || !node || !scope.contains(node) || pop.contains(node)) return null;
      return { text: text.length > 200 ? text.slice(0, 200) + '...' : text, node: node, sel: sel };
    }

    doc.addEventListener('mouseup', function (ev) {
      if (pop.contains(/** @type {Node} */ (ev.target)) || ev.target === chip) return;
      // The selection is final only once the mouseup has been handled.
      win.setTimeout(function () {
        var s = enabled ? selection() : null;
        if (!s) {
          chip.hidden = true;
          return;
        }
        picked = { text: s.text, node: s.node };
        var range = s.sel.getRangeAt(0);
        // jsdom's ranges have no layout.
        var r = range.getBoundingClientRect ? range.getBoundingClientRect() : {};
        chip.hidden = false;
        chip.style.left = Math.max(4, (r.right || ev.clientX) + 4) + 'px';
        chip.style.top = Math.max(4, (r.top || ev.clientY) - 28) + 'px';
      }, 0);
    });

    chip.addEventListener('mousedown', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
    });
    chip.addEventListener('click', function () {
      about = null;
      var r = chip.getBoundingClientRect();
      show('What is "' + picked.text + '"?', r.left, r.bottom + 6);
    });
    openButton.addEventListener('click', function () {
      about = null;
      var s = selection();
      picked = s ? { text: s.text, node: s.node } : { text: '', node: null };
      var r = openButton.getBoundingClientRect();
      show(s ? 'What is "' + s.text + '"?' : '', r.right - 420, r.bottom + 6);
    });
    close.addEventListener('click', hide);
    send.addEventListener('click', function () {
      if (asking) stop();
      else ask();
    });
    toChat.addEventListener('click', function () {
      var context = about || (opts.context ? opts.context(picked.node) : {});
      vscode.postMessage(
        Object.assign({}, context, {
          command: 'quickToChat',
          question: asked,
          answer: answer,
          selection: picked.text,
        }),
      );
      asking = 0;
      hide();
    });
    box.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        if (!asking) ask();
      }
    });
    // Inside the pop-up, keys are the pop-up's: the diagram's own (Escape, `?`) stay out.
    pop.addEventListener('keydown', function (ev) {
      ev.stopPropagation();
      if (ev.key === 'Escape') hide();
    });
    pop.addEventListener('mousedown', function (ev) {
      ev.stopPropagation();
    });
    pop.addEventListener('wheel', function (ev) {
      ev.stopPropagation();
    });
    doc.addEventListener('keydown', function (ev) {
      var t = /** @type {HTMLElement} */ (ev.target);
      var typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
      if (ev.key === '?' && !typing && pop.hidden && opts.button !== false && enabled) {
        ev.preventDefault();
        openButton.click();
      }
    });

    return {
      /** Open the pop-up about `context` (what the page sends with the question, such as a card's
       *  id), named `name` in its prompt, at `x`, `y`. */
      openAbout: function (context, name, x, y) {
        if (!enabled) return;
        picked = { text: '', node: null };
        about = context;
        show('', x, y);
        box.placeholder = 'Ask about ' + name + ', then press Enter';
      },
      /** Handles the extension's reply to a question; true when `msg` was one. */
      onMessage: function (msg) {
        if (msg && typeof msg.canAsk === 'boolean') setEnabled(msg.canAsk);
        if (!msg || typeof msg.command !== 'string' || msg.command.indexOf('quick') !== 0) {
          return false;
        }
        if (msg.id !== asking) return true;
        if (msg.command === 'quickText') {
          answer += msg.text;
          status.textContent = '';
          render(answer);
        } else if (msg.command === 'quickReading') {
          status.textContent = 'Reading the stone (' + msg.tool + ')...';
          answer += answer && !/\s$/.test(answer) ? '\n\n' : '';
        } else if (msg.command === 'quickDone') {
          asking = 0;
          send.textContent = 'Ask';
          if (msg.error) status.textContent = msg.error;
          else {
            status.textContent = '';
            if (msg.text) answer = msg.text;
            render(answer);
          }
        }
        return true;
      },
    };
  }

  window.JasperAskPopup = { wire: wire };
})();
