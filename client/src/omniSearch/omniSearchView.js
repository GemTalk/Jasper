/**
 * Webview-side behavior for the GemStone Search Phase-2 "Spotter" panel (omniSearchPanel.ts).
 *
 * Like listFilter.js / methodListView.js / debuggerView.js, this is read at runtime via
 * fs.readFileSync and injected into the webview as a <script> tag — it is NOT compiled into the
 * bundle. It lives in its own file so the rendering (a flat, relevance-ranked row list with per-row
 * category tags + own-highlighting), keyboard navigation, scope tabs, case indicator, the always-on
 * source-preview pane, and the footer count/load-more can be unit-tested in jsdom (see
 * omniSearchView.test.ts) instead of being trapped inside an inline webview <script> string.
 *
 * The host owns SEARCH (the engine); this script owns the CHROME. It sends the host user intent
 * (`query`, `setScope`, `toggleCase`, `togglePin`, `activate`, `references`, `back`, `loadMore`,
 * `loadAll`, `preview`, `close`) and renders the `config` / `results` / `busy` / `preview` /
 * `pinned` / `error` messages the host pushes back. Rows are addressed by the engine's stable
 * numeric id, echoed verbatim.
 *
 * Exposed as the global `OmniSearchView` so both the webview (classic <script>) and tests
 * (new Function(source)()) can reach `wire`.
 */
(function () {
  // Debounce for the source-preview request as the active row moves (~250ms so arrowing through rows
  // isn't chatty).
  var PREVIEW_DEBOUNCE_MS = 250;

  function wire(doc, vscode) {
    var tabsEl = doc.getElementById('tabs');
    var inputEl = doc.getElementById('query');
    var clearEl = doc.getElementById('clear');
    var caseEl = doc.getElementById('case');
    var regexEl = doc.getElementById('regex');
    var noticeEl = doc.getElementById('notice');
    var pinEl = doc.getElementById('pin');
    var resultsEl = doc.getElementById('results');
    var previewEl = doc.getElementById('preview');
    var countEl = doc.getElementById('count');
    var capNoteEl = doc.getElementById('capnote');
    var loadMoreEl = doc.getElementById('loadMore');
    var loadAllEl = doc.getElementById('loadAll');
    var breadcrumbEl = doc.getElementById('breadcrumb');
    var scopeHintEl = doc.getElementById('scopehint');
    var errorEl = doc.getElementById('error');
    var previewToggleEl = doc.getElementById('previewToggle');
    var scopeFilterEl = doc.getElementById('scopeFilter');
    var scopeFilterMenuEl = doc.getElementById('scopeFilterMenu');
    var matchModeEl = doc.getElementById('matchMode');
    var refIndicatorEl = doc.getElementById('refindicator');
    var refreshEl = doc.getElementById('refresh');
    // The last category list + active scope pushed from the host. The host owns scope; we just reflect
    // what it sent. Kept so the scope hint can name the scopes an All-scope search leaves out (see
    // updateScopeHint) and so Tab / Shift+Tab can cycle scopes from the field.
    var lastCategories = [];
    var lastScopeId = null;

    // The currently-rendered row elements, in display order — the target of Up/Down navigation.
    // `activeIndex` points into it; -1 = nothing active.
    var rows = [];
    // Rows with nested rows under them (a class and its methods) that the user folded, by label. A
    // re-render (typing to filter the list) keeps them folded; a list under another title does not.
    var collapsedGroups = {};
    var collapsedForTitle = null;
    // The trail card (see showCoach): closed with its ×, open again on a click on a step.
    var coachEl = null;
    var coachClosed = false;
    var activeIndex = -1;
    // Rows picked to ask about (indexes into `rows`): the selected row, plus any Ctrl/Cmd- or
    // Shift-clicked with it. Only Assistant Results picks several; elsewhere it is the selected row.
    var picked = [];
    var askBtn = doc.getElementById('askAbout');
    var multiPick = !!askBtn;
    // Whether the user chose the selected row: a new list selects its first row by itself, and a
    // click on that must select it, not unselect it.
    var chosen = false;
    var inPivot = false;
    var previewTimer = null;
    // The row whose setting details the pane shows; they are re-read when a setting changes.
    var settingPreviewId = null;
    // Keystroke coalescing for the search field. `debounceMs` is pushed from the host config; 0 means
    // search on every keystroke. Without this every character fanned out a full provider search — one
    // set of stone round-trips per keypress — and the `debounceMs` setting documented in the manifest
    // had no consumer at all once the Quick Pick (its only reader) was removed.
    var queryTimer = null;
    var debounceMs = 0;
    // The term the rows on screen answer, as the host echoes it (undefined until the first results),
    // and whether a search sent since is still unanswered.
    var shownTerm;
    var queryOut = false;
    // An Enter pressed before its term's results arrived — a paste then Enter beats the debounce and
    // the stone. Opening the active row then would open nothing, or a row left over from the previous
    // term, so it waits here for the matching results instead. Typing again, or leaving the panel,
    // cancels it.
    var pendingEnter = null;
    // When true, the references/senders gesture fills the preview pane with a sticky list (instead of
    // pivoting the left list). Pushed from the host config; false = the classic pivot.
    var referencesInPreview = false;
    // Plain-text label for the references gesture, per platform (Alt+Enter, or ⌥↩ on macOS). Pushed
    // from the host config message; the non-mac default covers the brief window before it arrives.
    var referencesKeyHint = 'Alt+Enter';
    // What the preview pane is currently showing: 'source' (of the active left row) or 'refs' (the
    // sticky references list). A new search or a new left-row selection returns it to 'source'.
    var previewMode = 'source';
    // The symbol the current references list is OF (selector / class name), highlighted in a sender's
    // source when a row is expanded inline.
    var refHighlightTerm = '';
    // The symbol a references PIVOT is showing the senders of, while one is up. The preview pane is
    // an ordinary source preview in that mode, and the search box still holds whatever was typed to
    // find the row — so without this the pane would mark the typed text rather than the send.
    var pivotHighlightTerm = '';
    // Mirrors the host's case-sensitivity so the preview-pane highlight matches how the search did.
    var caseSensitive = false;
    // Set when the NEXT results render should scroll the list back to the top — true for a fresh
    // search/clear/scope/case change, false for Load-more (which should keep your place).
    var scrollResetPending = true;
    // Whether the source-preview pane is shown. The pane costs the result list ~45% of its width,
    // which the bottom-docked panel (wide but short) can least afford. Seeded from the host config,
    // then owned here for the session — the host is never told, because hiding a pane has no effect
    // on the search. Turning it OFF also stops the per-row preview round-trips.
    var previewEnabled = true;
    // Categories the user is holding back from the "All" fan-out (ids). Mirrors the engine's own set;
    // the engine remains the authority — every results message refreshes this from it.
    var excludedFromAll = [];
    // The category descriptors last pushed by the host, for rebuilding the scope-filter menu.
    var tabCategories = [];
    // The live match algorithm, mirrored from the engine (which owns it, as it does case-sensitivity).
    var matchMode = 'fuzzy';
    // Regex search, mirrored from the engine. While it is on only Source can be searched, and the
    // search runs on Enter, not on each keystroke. `regexPending` is true while the rows shown are not
    // for the pattern in the box, so Enter searches instead of opening a row.
    var regexOn = false;
    // What the Methods pane's search button seeds: `Object>>` or `Object class>>`.
    var CLASS_SCOPE_SEED = /^[A-Za-z_]\w*(?:\s+class)?\s*>>$/;
    var regexAvailable = false;
    var regexPending = false;
    // No session: Settings is the only scope, so All, the code-only buttons and their key hints hide.
    var settingsOnly = false;

    function post(command, extra) {
      var msg = { command: command };
      if (extra) {
        for (var k in extra) {
          if (Object.prototype.hasOwnProperty.call(extra, k)) msg[k] = extra[k];
        }
      }
      vscode.postMessage(msg);
    }

    /** Drop a keystroke search that has not fired yet (a decisive gesture supersedes typing). */
    function cancelPendingQuery() {
      if (queryTimer) {
        clearTimeout(queryTimer);
        queryTimer = null;
      }
    }

    /**
     * Search for `value` after `debounceMs` of quiet, replacing any keystroke search still pending.
     * `debounceMs` of 0 (including before the host's first config message arrives) searches at once, so
     * the field is never unresponsive — it just is not coalesced yet.
     *
     * Marks the field busy at the moment it actually dispatches, NOT on each keystroke: during the quiet
     * window before the timer fires there is no stone work in flight, so a high `debounceMs` must not
     * leave the panel reading as busy with nothing happening. Busy means "a query is out to the host."
     */
    function sendQueryDebounced(value) {
      cancelPendingQuery();
      if (!debounceMs) {
        sendQuery(value);
        return;
      }
      queryTimer = setTimeout(function () {
        queryTimer = null;
        sendQuery(value);
      }, debounceMs);
    }

    function sendQuery(value) {
      setBusy(true);
      queryOut = true;
      post('query', { value: value });
    }

    /** Send a keystroke search still waiting out the debounce now, rather than after the delay. */
    function flushPendingQuery() {
      if (!queryTimer) return;
      cancelPendingQuery();
      sendQuery(inputEl.value);
    }

    // The references list filters on the client and keeps the term that found its row in the field,
    // so it never waits.
    function answersField(term) {
      if (inPivot) return true;
      return (typeof term === 'string' ? term : '').trim() === inputEl.value.trim();
    }

    /** Plain or Ctrl/Cmd+Enter: open the active row once the rows answer what is in the field. */
    function activateWhenAnswered(side) {
      // Not in a references list: the host would filter it before the activate arrived, so the
      // highlighted row's id would point into a different list.
      if (!inPivot) flushPendingQuery();
      if (queryOut && !answersField(shownTerm)) {
        pendingEnter = { side: side };
        return;
      }
      var id = activeRowId();
      if (id !== null) post('activate', { id: id, side: side });
    }

    // ── Highlighting ────────────────────────────────────────────────
    // Render `label` into `container` with the matched [start,end) ranges wrapped in <mark>. Built
    // from text nodes (never innerHTML) so a class/selector name can't inject markup, and so OUR
    // case-correct ranges are the only highlight (fixing the QuickPick's misleading built-in one).
    function renderLabel(container, label, ranges) {
      var safeRanges = (ranges || [])
        .filter(function (r) {
          return r && r.length === 2 && r[0] < r[1];
        })
        .slice()
        .sort(function (a, b) {
          return a[0] - b[0];
        });
      var pos = 0;
      for (var i = 0; i < safeRanges.length; i++) {
        var s = Math.max(pos, safeRanges[i][0]);
        var e = Math.min(label.length, safeRanges[i][1]);
        if (e <= s) continue;
        if (s > pos) container.appendChild(doc.createTextNode(label.slice(pos, s)));
        var mark = doc.createElement('mark');
        mark.textContent = label.slice(s, e);
        container.appendChild(mark);
        pos = e;
      }
      if (pos < label.length) container.appendChild(doc.createTextNode(label.slice(pos)));
    }

    // ── Tabs (labeled scope buttons — the Phase-2 upgrade over the icon-only title bar) ──
    // Two visually-separated groups: FILTERS (All + the always-on categories, which narrow the live
    // results) and SEARCHES (the explicit-only categories — Source/Literals/Categories/Settings —
    // which START a distinct search, most of them heavyweight). They behave differently, so a divider + a "Search:" label keeps
    // them from reading as one uniform row of filters (Eric's ask I).
    function makeTab(d, scopeId) {
      var b = doc.createElement('button');
      b.className = 'tab';
      b.textContent = d.label;
      b.setAttribute('role', 'tab');
      if (d.explicitOnly) {
        b.classList.add('explicit');
        if (d.cheap) b.classList.add('cheap');
        // The category's own search hint is the most useful tooltip ("Type text to find inside method
        // source", etc.); fall back to a generic line if none was provided.
        b.title = d.searchHint || 'Search ' + d.label.toLowerCase() + ' — type, then it runs';
      } else if (d.id === null) {
        b.title = 'Search everything';
      } else {
        b.title = 'Filter results to ' + d.label.toLowerCase();
      }
      if ((scopeId || null) === (d.id || null)) {
        b.classList.add('active');
        b.setAttribute('aria-selected', 'true');
      }
      if (regexOn && d.id !== 'source') {
        b.disabled = true;
        b.title = 'Regex searches method source only';
      }
      (function (id) {
        b.addEventListener('click', function () {
          scopeTo(id);
        });
      })(d.id);
      return b;
    }

    // Cycle the active scope one step in `dir` (+1 = next tab, -1 = previous), wrapping around, in the
    // exact left-to-right order the tabs render: All, then the filter scopes, then the explicit search
    // scopes. Posts setScope like a tab click does (the JetBrains Tab/Shift+Tab gesture).
    function orderedScopeIds() {
      var ids = settingsOnly ? [] : [null]; // "All"
      var searches = [];
      for (var i = 0; i < lastCategories.length; i++) {
        var c = lastCategories[i];
        (c.explicitOnly ? searches : ids).push(c.id);
      }
      return ids.concat(searches);
    }

    function cycleScope(dir) {
      var ids = orderedScopeIds();
      if (ids.length < 2) return;
      var cur = ids.indexOf(lastScopeId);
      if (cur < 0) cur = 0;
      var next = (cur + dir + ids.length) % ids.length;
      scopeTo(ids[next]);
    }

    function scopeTo(id) {
      scrollResetPending = true;
      // Highlighted now, not when its search answers: a search waiting for a run would otherwise
      // show its progress bar under the tab it is leaving.
      renderTabs(lastCategories, id);
      post('setScope', { scopeId: id });
      inputEl.focus();
    }

    function renderTabs(categories, scopeId) {
      tabsEl.textContent = '';
      var cats = categories || [];
      lastCategories = cats;
      lastScopeId = scopeId || null;
      setMatchMode(matchMode); // its tooltip says when the new scope ignores it
      var filters = settingsOnly ? [] : [{ id: null, label: 'All' }];
      var searches = [];
      for (var i = 0; i < cats.length; i++) {
        (cats[i].explicitOnly ? searches : filters).push(cats[i]);
      }
      for (var f = 0; f < filters.length; f++) tabsEl.appendChild(makeTab(filters[f], scopeId));
      if (searches.length && filters.length) {
        var sep = doc.createElement('span');
        sep.className = 'tabsep';
        sep.textContent = 'Search:';
        sep.setAttribute('aria-hidden', 'true');
        tabsEl.appendChild(sep);
      }
      for (var s = 0; s < searches.length; s++) tabsEl.appendChild(makeTab(searches[s], scopeId));
    }

    // ── Results ─────────────────────────────────────────────────────
    function clearActive() {
      if (activeIndex >= 0 && rows[activeIndex]) rows[activeIndex].classList.remove('active');
    }

    /** `quiet`: the row is selected for the user, not by them, so no chart is told it was picked. */
    function setActive(index, scroll, keepPicked, quiet) {
      if (rows.length === 0) {
        activeIndex = -1;
        setPicked([]);
        return;
      }
      clearActive();
      activeIndex = Math.max(0, Math.min(rows.length - 1, index));
      var el = rows[activeIndex];
      el.classList.add('active');
      if (!keepPicked) setPicked([activeIndex]);
      showCoach();
      if (scroll !== false && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
      // Assistant Results tells a chart drawn from the same steps which one is picked.
      if (!quiet && doc.body.classList.contains('results-only')) {
        post('rowPicked', { id: activeRowId() });
      }
      // A new left-row selection dismisses a sticky references list — the pane goes back to source.
      previewMode = 'source';
      requestPreview();
      refreshRefIndicator();
    }

    /** Under the selected step of a trail, a card with its note, so the reader sees where to start
     *  and what each step is for without hovering. Back and Next move the selection, and the
     *  preview pane follows it, as an arrow key would. */
    function showCoach() {
      if (coachEl && coachEl.parentNode) coachEl.parentNode.removeChild(coachEl);
      coachEl = null;
      var row = rows[activeIndex];
      if (coachClosed || !row || !row.coachText) return;
      var steps = [];
      for (var i = 0; i < rows.length; i++) if (rows[i].coachText) steps.push(i);
      var at = steps.indexOf(activeIndex);
      coachEl = doc.createElement('li');
      coachEl.className = 'coach';
      var head = doc.createElement('div');
      head.className = 'coach-head';
      // A step inside another (2.1) keeps its outline number, and still says how far along it is.
      var outline = /^(\d+(?:\.\d+)+)\. /.exec(row.coachLabel || '');
      head.textContent = outline
        ? 'Step ' + outline[1] + ' · ' + (at + 1) + ' of ' + steps.length
        : 'Step ' + (at + 1) + ' of ' + steps.length;
      var close = doc.createElement('button');
      close.type = 'button';
      close.className = 'coach-close';
      close.textContent = JasperSymbols.close;
      close.title = 'Hide the guide. Click a step to show it again.';
      close.setAttribute('aria-label', close.title);
      close.addEventListener('click', function (ev) {
        ev.stopPropagation();
        coachClosed = true;
        showCoach();
      });
      head.appendChild(close);
      coachEl.appendChild(head);
      var text = doc.createElement('div');
      text.className = 'coach-text';
      text.textContent = row.coachText;
      coachEl.appendChild(text);
      if (row.focusText) {
        var code = doc.createElement('pre');
        code.className = 'coach-focus';
        code.textContent = row.focusText;
        coachEl.appendChild(code);
      }
      var buttons = doc.createElement('div');
      buttons.className = 'coach-buttons';
      function button(label, title, onClick) {
        var b = doc.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.title = title;
        b.addEventListener('click', function (ev) {
          ev.stopPropagation();
          onClick();
        });
        buttons.appendChild(b);
        return b;
      }
      var id = activeRowId();
      var askStep = button(
        'Ask about this',
        'Ask the Jasper Assistant about this step',
        function () {
          askAboutPicked(askStep);
        },
      );
      askStep.className = 'secondary';
      button('Open', 'Open this method in an editor', function () {
        post('activate', { id: id, side: false });
      }).className = 'secondary';
      if (at > 0) {
        button('Back', 'The step before', function () {
          setActive(steps[at - 1]);
          focusCoachButton('Back');
        }).className = 'secondary';
      }
      if (at < steps.length - 1) {
        button('Next', 'The next step', function () {
          setActive(steps[at + 1]);
          focusCoachButton('Next');
        });
      } else {
        button('Done', 'Hide the guide. Click a step to show it again.', function () {
          coachClosed = true;
          showCoach();
        });
      }
      coachEl.appendChild(buttons);
      row.parentNode.insertBefore(coachEl, row.nextSibling);
    }

    /** Keep the focus on Back or Next as the card moves, so the keyboard can go on stepping. */
    function focusCoachButton(label) {
      if (!coachEl) return;
      var bs = coachEl.querySelectorAll('.coach-buttons button');
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].textContent === label) return bs[i].focus();
      }
      if (bs.length) bs[bs.length - 1].focus();
    }

    /** The Assistant Results view's row of tabs, one per list, each closed by its ×. */
    function renderResultTabs(tabs, active) {
      var strip = doc.getElementById('resulttabs');
      if (!strip) return;
      strip.textContent = '';
      if (tabs.length === 0) {
        var empty = doc.createElement('div');
        empty.className = 'results-empty';
        empty.textContent = 'Lists the Jasper Assistant shows open here, each in a tab of its own.';
        strip.appendChild(empty);
        return;
      }
      var prompt = '';
      tabs.forEach(function (t) {
        if (t.id === active && t.question) prompt = t.question;
        var b = doc.createElement('div');
        b.className = t.id === active ? 'result-tab active' : 'result-tab';
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', t.id === active ? 'true' : 'false');
        b.title = t.question ? t.title + '\nPrompt: ' + t.question : t.title;
        var name = doc.createElement('span');
        name.textContent = t.label;
        b.appendChild(name);
        var close = doc.createElement('button');
        close.type = 'button';
        close.className = 'close';
        close.textContent = JasperSymbols.close;
        close.title = 'Close ' + t.label;
        close.setAttribute('aria-label', close.title);
        close.addEventListener('click', function (ev) {
          ev.stopPropagation();
          post('closeTab', { tab: t.id });
        });
        b.appendChild(close);
        b.addEventListener('click', function () {
          if (t.id !== active) post('selectTab', { tab: t.id });
        });
        strip.appendChild(b);
      });
      if (prompt) renderPrompt(strip, prompt);
    }

    // Whether the prompt box is open; it stays open as tabs come and go, like the chart tab's.
    var promptOpen = false;

    /** The Prompt button at the end of the tab row, and, while it is pressed, the whole
     *  prompt the selected list answers, to copy or to change and send again. */
    function renderPrompt(strip, prompt) {
      var btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'results-prompt-btn';
      btn.textContent = 'Prompt';
      btn.title = 'Show the prompt to the Jasper Assistant that made this list';
      btn.setAttribute('aria-pressed', promptOpen ? 'true' : 'false');
      strip.appendChild(btn);
      var box = doc.createElement('div');
      box.className = 'results-prompt';
      box.hidden = !promptOpen;
      var head = doc.createElement('div');
      head.className = 'results-prompt-head';
      var name = doc.createElement('span');
      name.textContent = 'Prompt';
      head.appendChild(name);
      [
        [
          'editPrompt',
          'Edit in Assistant',
          "Put this prompt in the Jasper Assistant's message box, to change it and send it again",
        ],
        ['copyPrompt', 'Copy', 'Copy the prompt'],
      ].forEach(function (b) {
        var el = doc.createElement('button');
        el.type = 'button';
        el.className = b[0];
        el.textContent = b[1];
        el.title = b[2];
        el.addEventListener('click', function () {
          post(b[0], {});
        });
        head.appendChild(el);
      });
      box.appendChild(head);
      var text = doc.createElement('pre');
      text.textContent = prompt;
      box.appendChild(text);
      strip.appendChild(box);
      btn.addEventListener('click', function () {
        promptOpen = !promptOpen;
        box.hidden = !promptOpen;
        btn.setAttribute('aria-pressed', promptOpen ? 'true' : 'false');
      });
    }

    function setPicked(list) {
      for (var i = 0; i < picked.length; i++)
        if (rows[picked[i]]) rows[picked[i]].classList.remove('picked');
      picked = list.slice().sort(function (a, b) {
        return a - b;
      });
      if (picked.length > 1) {
        for (var j = 0; j < picked.length; j++) rows[picked[j]].classList.add('picked');
      }
      if (askBtn) {
        askBtn.style.display = picked.length ? '' : 'none';
        askBtn.textContent = picked.length > 1 ? 'Ask about ' + picked.length : 'Ask about this';
      }
    }

    /** No row selected, nothing picked: what a click on the only selected row leaves. */
    function clearSelection() {
      clearActive();
      activeIndex = -1;
      chosen = false;
      setPicked([]);
      showCoach();
      refreshRefIndicator();
    }

    function pickedIds() {
      return picked.map(function (i) {
        return Number(rows[i].getAttribute('data-id'));
      });
    }

    /** Ctrl/Cmd+click adds a row to the picked ones or takes it out; Shift+click picks every row from
     *  the selected one to it. Answers false for a plain click, which picks only its row. */
    function pickWithKeys(idx, ev) {
      if (!multiPick) return false;
      if (ev.shiftKey && activeIndex >= 0) {
        var from = Math.min(activeIndex, idx);
        var to = Math.max(activeIndex, idx);
        var range = [];
        for (var i = from; i <= to; i++) if (rows[i].style.display !== 'none') range.push(i);
        setPicked(range);
        setActive(idx, true, true);
        chosen = true;
        return true;
      }
      if (ev.ctrlKey || ev.metaKey) {
        var at = picked.indexOf(idx);
        if (at >= 0 && picked.length === 1) {
          if (chosen) clearSelection();
          chosen = true;
        } else if (at >= 0) {
          var rest = picked.slice(0, at).concat(picked.slice(at + 1));
          setPicked(rest);
          setActive(idx === activeIndex ? rest[rest.length - 1] : activeIndex, true, true);
        } else {
          setPicked(picked.concat(at >= 0 ? [] : [idx]));
          setActive(idx, true, true);
          chosen = true;
        }
        return true;
      }
      return false;
    }

    function activeRowId() {
      if (activeIndex < 0 || !rows[activeIndex]) return null;
      var raw = rows[activeIndex].getAttribute('data-id');
      return raw === null ? null : Number(raw);
    }

    function requestPreview() {
      if (previewTimer) clearTimeout(previewTimer);
      // Pane off: don't ask the host for source nobody will see. This is the "lighter mode" half of
      // the toggle — arrowing down a long list stops costing a preview round-trip per row.
      if (!previewEnabled) return;
      var id = activeRowId();
      if (id === null) return;
      previewTimer = setTimeout(function () {
        post('preview', { id: id });
      }, PREVIEW_DEBOUNCE_MS);
    }

    // References/senders of a row. In referencesInPreview mode the host replies with a `refPreview`
    // that fills the preview pane (leaving the left list alone); otherwise it's the classic list pivot.
    function requestReferences(id) {
      if (referencesInPreview) {
        post('referencesInline', { id: id });
      } else {
        scrollResetPending = true;
        post('references', { id: id });
      }
    }

    /** Give a row with nested rows a twisty that folds them away and back. Arrowing skips folded
     *  rows; one folded while selected hands the selection to its parent. */
    function makeGroup(group) {
      var key = group.key;
      var twisty = doc.createElement('button');
      twisty.className = 'twisty';
      group.li.insertBefore(twisty, group.li.firstChild);
      function apply(collapsed) {
        twisty.textContent = collapsed ? JasperSymbols.collapsed : JasperSymbols.expanded;
        twisty.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        twisty.title = collapsed ? 'Show its methods' : 'Hide its methods';
        // Inline: `.row` sets display, which beats the hidden attribute.
        for (var i = 0; i < group.children.length; i++) {
          group.children[i].style.display = collapsed ? 'none' : '';
        }
      }
      twisty.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var collapsed = !collapsedGroups[key];
        collapsedGroups[key] = collapsed;
        apply(collapsed);
        if (collapsed && group.children.indexOf(rows[activeIndex]) >= 0) {
          setActive(rows.indexOf(group.li));
        }
      });
      apply(!!collapsedGroups[key]);
    }

    /** The next row up (`step` -1) or down (1) from the selected one that is not folded away. */
    function nextShownRow(step) {
      for (var i = activeIndex + step; i >= 0 && i < rows.length; i += step) {
        if (rows[i].style.display !== 'none') return i;
      }
      return activeIndex;
    }

    function renderResults(view) {
      resultsEl.textContent = '';
      rows = [];
      inPivot = !!view.pivot;
      if (typeof view.referencesInPreview === 'boolean')
        referencesInPreview = view.referencesInPreview;
      // Flat, globally relevance-ranked list — no category grouping/dividers; each row wears a small
      // category tag instead so you still see what it is.
      var viewRows = view.rows || [];
      var groupTitle = view.pivot ? view.pivotTitle || '' : null;
      if (groupTitle !== collapsedForTitle) {
        collapsedGroups = {};
        collapsedForTitle = groupTitle;
        coachClosed = false;
      }
      var columns = Array.isArray(view.columns) && view.columns.length ? view.columns : null;
      resultsEl.classList.toggle('table', !!columns);
      if (columns) {
        lastTableView = view;
        tableNumeric = columns.map(function (_, i) {
          return isNumericColumn(viewRows, i);
        });
        resultsEl.style.setProperty('--table-cols', tableColumnWidths(columns, viewRows));
        resultsEl.appendChild(makeTableHead(columns, groupTitle || ''));
        viewRows = sortedTableRows(viewRows, tableSorts[groupTitle || '']);
      }
      var groups = [];
      var parent = null;
      chosen = false;
      for (var r = 0; r < viewRows.length; r++) {
        var li = makeRow(viewRows[r]);
        if (viewRows[r].nested && parent) {
          parent.children.push(li);
        } else {
          parent = { li: li, key: viewRows[r].label, children: [] };
          groups.push(parent);
        }
        resultsEl.appendChild(li);
      }
      for (var g = 0; g < groups.length; g++) {
        if (groups[g].children.length) makeGroup(groups[g]);
      }
      // A fresh search/clear/scope change scrolls back to the top; Load-more keeps your place.
      if (scrollResetPending) resultsEl.scrollTop = 0;
      scrollResetPending = false;
      // Restore a sensible active row (first result) whenever the list changes.
      if (rows.length > 0) setActive(0, false, false, true);
      else {
        activeIndex = -1;
        clearPreview();
      }
      // Any re-run (new term, case toggle, scope change) can leave the still-shown source preview
      // highlighting the OLD term; refresh it now rather than waiting for the debounced host round-
      // trip (which never comes when the active row is unchanged — same source, no repaint). See
      // `rehighlightSourcePreview` for why the host cannot be relied on here.
      rehighlightSourcePreview();
      updateFooter(view);
      refreshRefIndicator();
      // After renderTabs has refreshed the scope/category state for this reply.
      updateScopeHint();
    }

    // ── The divider between the list and the source preview: drag it, or use the arrow keys on it.
    // The share the list takes is kept in the webview's state, so it survives the panel hiding.
    var splitterEl = doc.getElementById('splitter');
    var bodyEl = doc.getElementById('body');
    var DEFAULT_SPLIT = 0.55;
    var split = DEFAULT_SPLIT;

    function setSplit(share, save) {
      split = Math.max(0.2, Math.min(0.85, share));
      resultsEl.style.flex = '1 1 ' + (split * 100).toFixed(1) + '%';
      if (previewEl) previewEl.style.flex = '1 1 ' + ((1 - split) * 100).toFixed(1) + '%';
      if (splitterEl) splitterEl.setAttribute('aria-valuenow', String(Math.round(split * 100)));
      if (save && vscode.setState) {
        var state = (vscode.getState && vscode.getState()) || {};
        state.split = split;
        vscode.setState(state);
      }
    }

    if (splitterEl && bodyEl) {
      var saved = vscode.getState && vscode.getState();
      if (saved && typeof saved.split === 'number') setSplit(saved.split, false);
      splitterEl.addEventListener('pointerdown', function (ev) {
        ev.preventDefault();
        if (splitterEl.setPointerCapture) splitterEl.setPointerCapture(ev.pointerId);
        splitterEl.classList.add('dragging');
        var move = function (e) {
          var box = bodyEl.getBoundingClientRect();
          if (box.width > 0) setSplit((e.clientX - box.left) / box.width, false);
        };
        var up = function () {
          splitterEl.removeEventListener('pointermove', move);
          splitterEl.removeEventListener('pointerup', up);
          splitterEl.classList.remove('dragging');
          setSplit(split, true);
        };
        splitterEl.addEventListener('pointermove', move);
        splitterEl.addEventListener('pointerup', up);
      });
      splitterEl.addEventListener('keydown', function (ev) {
        if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
        // The page's own arrow keys move through the rows.
        ev.preventDefault();
        ev.stopPropagation();
        setSplit(split + (ev.key === 'ArrowLeft' ? -0.05 : 0.05), true);
      });
      splitterEl.addEventListener('dblclick', function () {
        setSplit(DEFAULT_SPLIT, true);
      });
    }

    // ── Tables: rows with cells, under headings that sort them. The sort is kept per list title, so
    // filtering or coming back to a tab keeps it. Rows are sorted here, not by the host, since their
    // ids, not their order, tie them to what they open.
    var tableSorts = {};
    var lastTableView = null;
    var tableNumeric = [];

    function cellNumber(text) {
      return Number(text.replace(/,/g, ''));
    }

    function isNumericColumn(viewRows, col) {
      var any = false;
      for (var i = 0; i < viewRows.length; i++) {
        var c = (viewRows[i].cells && viewRows[i].cells[col]) || '';
        if (c === '') continue;
        if (!isFinite(cellNumber(c))) return false;
        any = true;
      }
      return any;
    }

    /** Empty cells go last whichever way the column is sorted. */
    function sortedTableRows(viewRows, sort) {
      if (!sort) return viewRows;
      var numeric = isNumericColumn(viewRows, sort.col);
      var cellOf = function (r) {
        return (r.cells && r.cells[sort.col]) || '';
      };
      return viewRows.slice().sort(function (a, b) {
        var x = cellOf(a);
        var y = cellOf(b);
        if (x === '' || y === '') return (x === '' ? 1 : 0) - (y === '' ? 1 : 0);
        var d = numeric
          ? cellNumber(x) - cellNumber(y)
          : x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' });
        return sort.desc ? -d : d;
      });
    }

    function tableColumnWidths(columns, viewRows) {
      return columns
        .map(function (name, i) {
          var widest = name.length + 2;
          viewRows.forEach(function (r) {
            var c = r.cells && r.cells[i];
            if (c && c.length > widest) widest = c.length;
          });
          return 'minmax(4ch, ' + Math.min(widest, 40) + 'ch)';
        })
        .join(' ');
    }

    /** The headings: a click sorts by that column, a second click the other way. */
    function makeTableHead(columns, key) {
      var li = doc.createElement('li');
      li.className = 'table-head';
      var sort = tableSorts[key];
      columns.forEach(function (name, i) {
        var on = !!sort && sort.col === i;
        var b = doc.createElement('button');
        b.className = tableNumeric[i] ? 'cell num' : 'cell';
        b.textContent =
          name +
          (on
            ? sort.desc
              ? ' ' + JasperSymbols.sortDescending
              : ' ' + JasperSymbols.sortAscending
            : '');
        b.title = 'Sort by ' + name;
        b.setAttribute('aria-sort', on ? (sort.desc ? 'descending' : 'ascending') : 'none');
        b.addEventListener('click', function () {
          tableSorts[key] = { col: i, desc: on && !sort.desc };
          if (lastTableView) renderResults(lastTableView);
        });
        li.appendChild(b);
      });
      return li;
    }

    function makeRow(row) {
      var li = doc.createElement('li');
      li.className = row.nested ? 'row nested' : 'row';
      li.setAttribute('data-id', String(row.id));

      if (row.cells) {
        li.classList.add('table-row');
        row.cells.forEach(function (text, i) {
          var cell = doc.createElement('span');
          cell.className = tableNumeric[i] ? 'cell num' : 'cell';
          cell.textContent = text;
          cell.title = text;
          li.appendChild(cell);
        });
        return finishRow(li, row);
      }

      var label = doc.createElement('span');
      label.className = 'label';
      renderLabel(label, row.label, row.ranges);
      li.appendChild(label);

      if (row.categoryLabel) {
        var cat = doc.createElement('span');
        cat.className = 'cat';
        cat.textContent = row.categoryLabel;
        li.appendChild(cat);
      }

      if (row.description) {
        var desc = doc.createElement('span');
        desc.className = 'desc';
        desc.textContent = row.description;
        if (row.detail) desc.title = row.detail;
        li.appendChild(desc);
      }

      if (row.referenceable) {
        var ref = doc.createElement('button');
        ref.className = 'refbtn';
        ref.textContent = JasperSymbols.findReferences;
        var refLabel = (row.referenceTitle || 'Find references') + ' (' + referencesKeyHint + ')';
        ref.title = refLabel;
        ref.setAttribute('aria-label', refLabel);
        (function (id) {
          ref.addEventListener('click', function (ev) {
            ev.stopPropagation();
            requestReferences(id);
          });
        })(row.id);
        li.appendChild(ref);
      }

      if (row.categoryId === 'settings') {
        li.classList.add('setting-row');
        // Feeds the row's right-click menu (Copy Setting ID / Open in settings.json) in package.json.
        li.setAttribute(
          'data-vscode-context',
          JSON.stringify({
            webviewSection: 'settingRow',
            settingKey: row.label,
            preventDefaultContextMenuItems: true,
          }),
        );
      }

      return finishRow(li, row);
    }

    /** What every row does when clicked, however it is drawn. */
    function finishRow(li, row) {
      if (row.coach) {
        li.coachText = row.coach;
        li.coachLabel = row.label;
      }
      if (row.highlight) li.highlightTerm = row.highlight;
      if (row.focus) li.focusText = row.focus;
      // Inline: a trail can go deeper than the one level `.nested` styles.
      if (row.depth) li.style.paddingLeft = 10 + 20 * row.depth + 'px';
      var idx = rows.length;
      li.addEventListener('click', function (ev) {
        if (pickWithKeys(idx, ev)) return;
        // A click on the step whose card is showing folds the card away; another click opens it.
        if (idx === activeIndex && li.coachText && picked.length === 1) {
          coachClosed = !coachClosed;
          showCoach();
          return;
        }
        // In Assistant Results a click on the only selected row, once chosen, unselects it.
        if (multiPick && idx === activeIndex && picked.length === 1 && chosen) {
          clearSelection();
          return;
        }
        chosen = true;
        coachClosed = false;
        setActive(idx);
      });
      li.addEventListener('dblclick', function () {
        pendingEnter = null;
        post('activate', { id: row.id, side: false });
      });
      rows.push(li);
      return li;
    }

    // ── Footer (count + elegant load controls — replaces the two synthetic list rows) ──
    // Scopes whose own server scan was capped this run (see OmniViewData.truncations). A capped scan
    // stops early, so its rows are a floor: the note next to the count names the scope and the number.
    // Before this, hitting the wall looked identical to having found everything.
    function truncationsOf(view) {
      return Array.isArray(view.truncations) ? view.truncations : [];
    }

    function updateFooter(view) {
      var n = view.shownCount || 0;
      var capped = truncationsOf(view);
      // The walls Load-more cannot get past. Only these get the note: for the rest it would fire while
      // "Load more" is sitting right there working, telling the user to narrow their search for no reason.
      var walls = capped.filter(function (t) {
        return t.atCeiling !== false;
      });
      var text;
      // Never print "N results" for a capped scan: at the ceiling both the `exact` and the neither-flag
      // branch used to read "200 results", the one thing we know it isn't. With nothing left to load and
      // the note beside it saying the search was cut off, the count is just what is shown: "500+ shown"
      // read as if more than 500 were on screen.
      if (n === 0) text = inPivot ? 'No references' : '';
      else if (view.exact) text = n + (n === 1 ? ' result' : ' results');
      else if (walls.length && !view.hasMore) text = n + ' shown';
      else if (view.hasMore || capped.length || view.moreMatch) text = n + '+ shown';
      else text = n + (n === 1 ? ' result' : ' results');
      countEl.textContent = text;
      updateCapNote(walls);
      var showLoad = !!view.hasMore && !view.exact;
      loadMoreEl.style.display = showLoad ? '' : 'none';
      loadAllEl.style.display = showLoad ? '' : 'none';
    }

    /**
     * The visible "we stopped looking" line, right after the count so the two read as one statement.
     *
     * Toggles `visibility`, NOT `display`, and always with an explicit value:
     *  - `display: none` would remove the flex item, so the footer's slack would move to another item
     *    and one 10px gap would vanish — the Load buttons visibly jumped each time the note appeared or
     *    went away (both it and the buttons can be on screen at once). Keeping the item in flow makes it
     *    the constant slack absorber, so the buttons never move.
     *  - clearing the inline value instead of setting one would fall back to the stylesheet, where a
     *    `display: none` rule would leave the note permanently invisible. That is how it first shipped,
     *    and a test asserting merely "not none" could not tell the difference.
     */
    function updateCapNote(capped) {
      if (!capNoteEl) return;
      if (!capped.length) {
        capNoteEl.textContent = '';
        capNoteEl.title = '';
        capNoteEl.style.visibility = 'hidden';
        return;
      }
      // "Methods scan capped at 400" — per scope, since under the all-scope only some of them cap.
      // Shows `ceiling` (the configured maxServerScan), NOT `scanned`: they differ whenever the
      // over-fetch was the tighter bound, and `scanned` climbs on each Load-more, so it read as a
      // limit the user never set and never held still.
      var parts = capped.map(function (t) {
        return (t.categoryLabel || t.categoryId) + ' scan capped at ' + (t.ceiling || t.scanned);
      });
      capNoteEl.textContent =
        JasperSymbols.needsAttention +
        ' ' +
        parts.join(' · ') +
        ' — narrow the search for the rest';
      // Why the cap exists, why loading more can't help, and the setting that changes it. Only the
      // Methods scan has a setting; Source and Literals stop at a fixed limit on the stone.
      var methodsCapped = capped.some(function (t) {
        return t.categoryId === 'methods';
      });
      var othersCapped = capped.some(function (t) {
        return t.categoryId !== 'methods';
      });
      capNoteEl.title =
        (methodsCapped
          ? 'This search walks every selector of every class in your symbol list, so it stops once it has ' +
            'collected enough matches — otherwise every keystroke would scan the whole image.\n\n'
          : 'This search answers at most a fixed number of methods, and no setting changes it.\n\n') +
        'That means more matches exist than are shown, and Load more / Load all cannot reach them: ' +
        'the limit is on what gets fetched, not on what gets displayed.\n\n' +
        (methodsCapped
          ? 'Narrow the search term to see the rest, or raise the limit with the setting ' +
            '"gemstone.omniSearch.maxServerScan" (a wider net costs a slower search on every keystroke).' +
            (othersCapped
              ? ' Source and Literals stop at a fixed limit that no setting changes.'
              : '')
          : 'Narrow the search term to see the rest.');
      capNoteEl.style.visibility = 'visible';
    }

    function clearPreview() {
      previewMode = 'source';
      previewEl.textContent = '';
      previewEl.classList.remove('has-content');
    }

    // ── Preview-pane toggle (#40) ───────────────────────────────────
    // Purely a chrome concern — the host is never told. Off hides the pane (so the result list gets
    // the whole width) AND stops the per-row source requests; on re-fills it for the active row.
    function setPreviewEnabled(on) {
      previewEnabled = !!on;
      if (previewEnabled) doc.body.classList.remove('no-preview');
      else doc.body.classList.add('no-preview');
      if (previewToggleEl) {
        if (previewEnabled) previewToggleEl.classList.add('active');
        else previewToggleEl.classList.remove('active');
        previewToggleEl.setAttribute('aria-pressed', previewEnabled ? 'true' : 'false');
        previewToggleEl.title = previewEnabled
          ? 'Source preview: ON — click to give the width back to the results'
          : 'Source preview: OFF — click to show the preview pane';
      }
      if (!previewEnabled) {
        // Drop any in-flight request so a late reply can't repopulate a hidden pane.
        if (previewTimer) {
          clearTimeout(previewTimer);
          previewTimer = null;
        }
        clearPreview();
      } else {
        requestPreview();
      }
    }

    // ── Scope filter: which scopes "All" runs (#41) ─────────────────
    // Only the ordinary categories are offered: the explicit-only ones (Source/Literals/Categories/Settings)
    // are already outside "All" permanently, so listing them would suggest a choice that isn't one.
    function excludableCategories() {
      var out = [];
      for (var i = 0; i < tabCategories.length; i++) {
        if (!tabCategories[i].explicitOnly) out.push(tabCategories[i]);
      }
      return out;
    }

    function isExcluded(id) {
      return excludedFromAll.indexOf(id) >= 0;
    }

    function renderScopeFilter() {
      if (!scopeFilterMenuEl) return;
      scopeFilterMenuEl.textContent = '';
      var cats = excludableCategories();
      var title = doc.createElement('div');
      title.className = 'scope-opt-title';
      title.textContent = 'Scopes included in All';
      scopeFilterMenuEl.appendChild(title);
      for (var i = 0; i < cats.length; i++) {
        scopeFilterMenuEl.appendChild(makeScopeOption(cats[i]));
      }
      // The button reads "active" whenever something is held back, so a narrowed All is visible
      // without opening the menu — otherwise a missing category looks like a search bug.
      if (scopeFilterEl) {
        var narrowed = excludedFromAll.length > 0;
        if (narrowed) scopeFilterEl.classList.add('active');
        else scopeFilterEl.classList.remove('active');
        scopeFilterEl.title = narrowed
          ? 'All is narrowed — ' + excludedFromAll.length + ' scope(s) left out. Click to change.'
          : 'Choose which scopes the All search runs';
      }
    }

    function makeScopeOption(cat) {
      var included = !isExcluded(cat.id);
      var b = doc.createElement('button');
      b.className = 'scope-opt' + (included ? '' : ' off');
      b.setAttribute('role', 'menuitemcheckbox');
      b.setAttribute('aria-checked', included ? 'true' : 'false');
      b.setAttribute('data-scope-id', cat.id);

      var box = doc.createElement('span');
      box.className = 'box';
      box.textContent = included ? JasperSymbols.done : ' ';
      b.appendChild(box);

      var label = doc.createElement('span');
      label.textContent = cat.label;
      b.appendChild(label);

      b.addEventListener('click', function (ev) {
        ev.stopPropagation();
        toggleScopeExclusion(cat.id);
      });
      return b;
    }

    function toggleScopeExclusion(id) {
      var next = [];
      var found = false;
      for (var i = 0; i < excludedFromAll.length; i++) {
        if (excludedFromAll[i] === id) found = true;
        else next.push(excludedFromAll[i]);
      }
      if (!found) next.push(id);
      excludedFromAll = next;
      renderScopeFilter(); // repaint immediately; the host's reply confirms it
      scrollResetPending = true;
      post('setExcludedFromAll', { excludedFromAll: excludedFromAll });
    }

    function setScopeMenuOpen(open) {
      if (!scopeFilterMenuEl || !scopeFilterEl) return;
      if (open) {
        renderScopeFilter();
        scopeFilterMenuEl.removeAttribute('hidden');
      } else {
        scopeFilterMenuEl.setAttribute('hidden', '');
      }
      scopeFilterEl.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    function scopeMenuOpen() {
      return !!scopeFilterMenuEl && !scopeFilterMenuEl.hasAttribute('hidden');
    }

    // ── Match algorithm, switchable mid-search (#42) ────────────────
    // A three-state chip rather than a menu: it always SHOWS the current algorithm as text, which is
    // both the label and the affordance, and cycling is one click. `matchMode` is engine-owned (like
    // case sensitivity), so every results message refreshes it and the chip cannot drift.
    var MATCH_MODES = ['fuzzy', 'substring', 'prefix'];
    var MATCH_MODE_LABEL = { fuzzy: 'Fuzzy', substring: 'Substring', prefix: 'Prefix' };
    var MATCH_MODE_HELP = {
      fuzzy:
        'Fuzzy — letters in order, gaps allowed (oc matches OrderedCollection; in Source, within one identifier)',
      substring: 'Substring — the text must appear as-is, anywhere',
      // Over Source the target is a whole method body, where "starts with" has no
      // useful reading, so Prefix means the match starts a token there. Said in one
      // line because the chip is global and the user cannot see which rule applies.
      prefix:
        'Prefix — the name must start with what you typed (in Source: the match starts a word)',
    };

    function setMatchMode(mode) {
      matchMode = MATCH_MODES.indexOf(mode) >= 0 ? mode : 'fuzzy';
      if (!matchModeEl) return;
      matchModeEl.textContent = MATCH_MODE_LABEL[matchMode];
      matchModeEl.disabled = regexOn;
      var scope = currentScope();
      matchModeEl.title = regexOn
        ? 'Has no effect on a regular expression search'
        : scope && typeof scope.matchRule === 'string'
          ? MATCH_MODE_LABEL[matchMode] + ' has no effect in ' + scope.label + ' — click to change'
          : MATCH_MODE_HELP[matchMode] + ' — click to change';
      matchModeEl.setAttribute('aria-label', 'Match algorithm: ' + MATCH_MODE_LABEL[matchMode]);
    }

    function currentScope() {
      for (var i = 0; i < lastCategories.length; i++) {
        if (lastCategories[i].id === lastScopeId) return lastCategories[i];
      }
      return null;
    }

    // ── Regular expression search ─────────────────────────────────
    var REGEX_HELP_ON =
      'Regular expression search over method source: ON. Press Enter to search. ' +
      'May take a while on a large image; Cancel on the progress notice stops it. ' +
      'Matches one line at a time; use \\n or \\r to match across lines (\\s does not), ' +
      'which skips methods too long to search that way. Click to turn off.';
    var REGEX_HELP_OFF =
      'Regular expression search over method source: OFF. Click to turn on, type a pattern, ' +
      'then press Enter.';
    var REGEX_HELP_UNAVAILABLE =
      'Regular expression search needs the server plugin. Install or update the server plugin ' +
      '(GemStone: Install Server Support) to use it.';

    function setRegex(on, available) {
      regexOn = !!on;
      regexAvailable = !!available;
      if (!regexEl) return;
      if (regexOn) regexEl.classList.add('active');
      else regexEl.classList.remove('active');
      regexEl.setAttribute('aria-pressed', regexOn ? 'true' : 'false');
      // Always usable while on, so it can be turned off even if the support went away.
      regexEl.disabled = !regexAvailable && !regexOn;
      regexEl.title = regexOn
        ? REGEX_HELP_ON
        : regexAvailable
          ? REGEX_HELP_OFF
          : REGEX_HELP_UNAVAILABLE;
      setMatchMode(matchMode); // the chip is greyed out while regex is on
    }

    // Same text as the engine's REGEX_SEARCHING_NOTICE (omniEngine.ts).
    var REGEX_SEARCHING_NOTICE = 'Searching…';

    function setNotice(text, isError) {
      if (!noticeEl) return;
      noticeEl.textContent = text || '';
      if (isError) noticeEl.classList.add('error');
      else noticeEl.classList.remove('error');
      noticeEl.style.display = text ? 'block' : 'none';
    }

    // The typed text the source preview marks. A regex is not literal text, so in regex mode the
    // preview marks the matches the stone found instead (showPreview's `matches`).
    function previewTerm() {
      return regexOn ? '' : inputEl.value.trim();
    }

    function nextMatchMode() {
      return MATCH_MODES[(MATCH_MODES.indexOf(matchMode) + 1) % MATCH_MODES.length];
    }

    // ── Inbound host messages ───────────────────────────────────────
    function onMessage(event) {
      var msg = event.data || {};
      if (ask && ask.onMessage(msg)) return;
      switch (msg.command) {
        case 'config':
          setSettingsOnly(msg.settingsOnly);
          if (typeof msg.referencesInPreview === 'boolean')
            referencesInPreview = msg.referencesInPreview;
          if (typeof msg.keyHint === 'string') referencesKeyHint = msg.keyHint;
          // Starting values for the preview toggle and the All-scope filter. `previewPane`
          // arrives ONLY here: after this the toggle is the webview's own, so results
          // messages must not carry (and undo) it.
          if (typeof msg.previewPane === 'boolean') setPreviewEnabled(msg.previewPane);
          if (Array.isArray(msg.excludedFromAll)) excludedFromAll = msg.excludedFromAll.slice();
          setRegex(msg.regex, msg.regexAvailable);
          if (typeof msg.matchMode === 'string') setMatchMode(msg.matchMode);
          if (typeof msg.debounceMs === 'number' && msg.debounceMs >= 0)
            debounceMs = msg.debounceMs;
          tabCategories = msg.categories || [];
          renderTabs(msg.categories, msg.scopeId);
          renderScopeFilter();
          setCase(msg.caseSensitive);
          setPin(msg.pinned);
          updateClearVisibility();
          updateScopeHint();
          if (typeof msg.placeholder === 'string') inputEl.placeholder = msg.placeholder;
          break;
        case 'results':
          // Row ids are positions in the list, so a new list can give a non-setting row the same id.
          settingPreviewId = null;
          setError('');
          setSettingsOnly(msg.settingsOnly);
          if (Array.isArray(msg.excludedFromAll)) excludedFromAll = msg.excludedFromAll.slice();
          setRegex(msg.regex, msg.regexAvailable);
          // An answer for a pattern the box has since moved on from leaves Enter searching.
          regexPending = !!msg.regexPending || (regexOn && !answersField(msg.term));
          setNotice(msg.notice, msg.noticeIsError);
          if (typeof msg.matchMode === 'string') setMatchMode(msg.matchMode);
          tabCategories = msg.categories || [];
          renderTabs(msg.categories, msg.scopeId);
          renderScopeFilter();
          setCase(msg.caseSensitive);
          setPin(msg.pinned);
          updateClearVisibility();
          if (typeof msg.placeholder === 'string') inputEl.placeholder = msg.placeholder;
          setBreadcrumb(msg.pivot ? msg.pivotTitle : '', msg.pivot ? msg.pivotHint : '');
          pivotHighlightTerm = msg.pivot ? msg.pivotTarget || '' : '';
          renderResults(msg);
          setBusy(false);
          shownTerm = msg.term;
          if (answersField(shownTerm)) queryOut = false;
          if (pendingEnter && answersField(shownTerm)) {
            var waiting = pendingEnter;
            pendingEnter = null;
            var answeredId = activeRowId();
            if (answeredId !== null) post('activate', { id: answeredId, side: waiting.side });
          }
          break;
        case 'pinned':
          setPin(msg.pinned);
          break;
        case 'resultTabs':
          renderResultTabs(msg.tabs || [], msg.active);
          break;
        case 'selectRow':
          setActive(msg.index, true, false, true);
          break;
        case 'busy':
          setBusy(!!msg.on);
          // A search stopped without an answer (superseded or cancelled) must not leave this showing.
          if (!msg.on && noticeEl && noticeEl.textContent === REGEX_SEARCHING_NOTICE) setNotice('');
          break;
        case 'reset':
          resetView();
          setWaiting(false);
          break;
        case 'waiting':
          setWaiting(!!msg.on);
          break;
        case 'preview':
          // Ignore a stale preview for a row that's no longer active, or one that arrives while the
          // pane is showing a sticky references list (referencesInPreview mode).
          if (previewMode === 'source' && msg.id === activeRowId()) {
            showPreview(msg.source, msg.title, msg.matches, msg.focus);
            settingPreviewId = null;
          }
          break;
        case 'settingPreview':
          if (previewMode === 'source' && msg.id === activeRowId()) {
            showSettingPreview(msg.setting);
            settingPreviewId = msg.id;
          }
          break;
        case 'settingsChanged':
          if (
            previewMode === 'source' &&
            settingPreviewId !== null &&
            settingPreviewId === activeRowId()
          )
            requestPreview();
          break;
        case 'refPreview':
          // Fill the preview pane with the row's references/senders — but only if that row is still
          // the active one (a fast re-selection could have superseded the request).
          if (msg.forId === activeRowId()) {
            showRefPreview(msg.title, msg.rows, msg.highlightTerm);
            settingPreviewId = null;
          }
          break;
        case 'referenceSource':
          // Inline source for an expanded reference row.
          fillReferenceSource(msg.refId, msg.source);
          break;
        case 'error':
          setError(msg.message || '');
          setBusy(false);
          if (noticeEl && noticeEl.textContent === REGEX_SEARCHING_NOTICE) setNotice('');
          // Only a failure that means no results are coming ends the wait: not a notice being cleared
          // (empty message), and not another action failing (`failed` names it) while the search
          // is still out.
          if (msg.message && (!msg.failed || msg.failed === 'query')) {
            pendingEnter = null;
            queryOut = false;
          }
          break;
        case 'focusInput':
          // `Object>>` / `Object class>>` names a class to search inside. A Classes or Source tab
          // would list none of its methods, and regex mode would search method source for the text.
          var classSeed = !!msg.seed && CLASS_SCOPE_SEED.test(msg.seed);
          if (classSeed) {
            // One message: a separate setScope would be dropped while regex waits for a running
            // search to stop.
            if (regexOn) {
              post('toggleRegex', { scopeId: 'methods' });
              setRegex(false, regexAvailable);
            } else if (lastScopeId !== 'methods') {
              post('setScope', { scopeId: 'methods' });
            }
          }
          // An empty seed clears the box: the Databases gear opens on every setting.
          if (typeof msg.seed === 'string') {
            inputEl.value = msg.seed;
            inputEl.dispatchEvent(new Event('input')); // search it as if typed
          }
          inputEl.focus();
          // The user types the selector next, so the caret goes after a class seed rather than
          // selecting it for replacement.
          if (classSeed) {
            inputEl.setSelectionRange(msg.seed.length, msg.seed.length);
          } else {
            inputEl.select();
          }
          break;
        case 'setInput':
          // A search run from outside the view (the Jasper Assistant); the results follow.
          inputEl.value = msg.value || '';
          updateClearVisibility();
          break;
      }
    }

    // ── Finding a send in method source ─────────────────────────────────────────
    //
    // The references/senders preview marks the symbol the list is references OF. A literal substring
    // search cannot do that job: a keyword selector is never written as one token (`on:do:` appears as
    // `on: Error do: [...]`), a one-keyword selector is a substring of a longer one (`at:` inside
    // `at:put:`), and any selector is a substring of a longer identifier (`printString` inside
    // `printStringLimitedTo:`). So the source is scanned as Smalltalk rather than as text, and what is
    // marked is the send site: each keyword part of a keyword send, or the selector token of a unary
    // or binary send, or the name of a global reference.
    //
    // Scanning, not parsing: the tokens plus bracket nesting are enough to group keyword parts into
    // sends, and a full AST would need the whole vendored parser in the webview. Source that does not
    // lex cleanly degrades to fewer marks, never to a thrown error or lost text.

    // The characters GemStone allows in a binary selector. `|` and `^` are handled before this set is
    // consulted — they are overwhelmingly a separator and a return, and treating them as binary
    // selectors would swallow the block-argument bar and the caret.
    var BINARY_CHARS = '+-*/\\~<>=&@%,?!';

    function isDigit(c) {
      return c >= '0' && c <= '9';
    }

    function isLetter(c) {
      return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
    }

    function isIdentChar(c) {
      return isLetter(c) || isDigit(c);
    }

    /**
     * Lex `src` into tokens carrying their source offsets. Comments, strings, character literals,
     * symbols and literal arrays each become ONE token, which is what keeps the selector inside a
     * comment or a `#at:put:` symbol from being mistaken for a send.
     *
     * `keyword` tokens include their trailing colon (`at:`); `:=` is an `assign`, and `:e` a block
     * argument, so neither is confused with one.
     */
    function lexSmalltalk(src) {
      var tokens = [];
      var n = src.length;
      var i = 0;
      var start;
      function push(kind, from) {
        tokens.push({ kind: kind, text: src.slice(from, i), start: from, end: i });
      }
      // Consume from `i` to the matching close of a bracket run that opens at `i`, so a literal array
      // is one token however deeply it nests.
      function skipBalanced(open, close) {
        var depth = 0;
        while (i < n) {
          var ch = src.charAt(i);
          if (ch === open) depth++;
          else if (ch === close) {
            depth--;
            i++;
            if (depth === 0) return;
            continue;
          } else if (ch === "'") {
            i++;
            while (i < n && !(src.charAt(i) === "'" && src.charAt(i + 1) !== "'")) {
              i += src.charAt(i) === "'" ? 2 : 1;
            }
          }
          i++;
        }
      }
      while (i < n) {
        var c = src.charAt(i);
        if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f') {
          i++;
          continue;
        }
        start = i;
        if (c === '"') {
          // A doubled "" is an escaped quote inside the comment, not the end of it.
          i++;
          while (i < n && !(src.charAt(i) === '"' && src.charAt(i + 1) !== '"')) {
            i += src.charAt(i) === '"' ? 2 : 1;
          }
          i++;
          push('comment', start);
          continue;
        }
        if (c === "'") {
          i++;
          while (i < n && !(src.charAt(i) === "'" && src.charAt(i + 1) !== "'")) {
            i += src.charAt(i) === "'" ? 2 : 1;
          }
          i++;
          push('string', start);
          continue;
        }
        if (c === '$') {
          i += 2; // $x — the character after $ is the literal, whatever it is
          push('char', start);
          continue;
        }
        if (c === '#') {
          var after = src.charAt(i + 1);
          if (after === '(' || after === '[') {
            i++;
            skipBalanced(after, after === '(' ? ')' : ']');
            push('literalArray', start);
            continue;
          }
          if (after === "'") {
            i += 2;
            while (i < n && !(src.charAt(i) === "'" && src.charAt(i + 1) !== "'")) {
              i += src.charAt(i) === "'" ? 2 : 1;
            }
            i++;
            push('symbol', start);
            continue;
          }
          i++;
          while (i < n && (isIdentChar(src.charAt(i)) || src.charAt(i) === ':')) i++;
          while (i < n && BINARY_CHARS.indexOf(src.charAt(i)) >= 0) i++;
          push('symbol', start);
          continue;
        }
        if (isDigit(c)) {
          while (i < n && isDigit(src.charAt(i))) i++;
          if (src.charAt(i) === 'r') {
            // A radix literal (16rFF) — the digits after `r` may be letters.
            i++;
            while (i < n && isIdentChar(src.charAt(i))) i++;
          }
          // Only a `.` FOLLOWED BY A DIGIT is a decimal point; otherwise it ends the statement.
          if (src.charAt(i) === '.' && isDigit(src.charAt(i + 1))) {
            i++;
            while (i < n && isDigit(src.charAt(i))) i++;
          }
          var suffix = src.charAt(i);
          if (suffix === 'e' || suffix === 'd' || suffix === 'q' || suffix === 's') {
            i++;
            if (src.charAt(i) === '-') i++;
            while (i < n && isDigit(src.charAt(i))) i++;
          }
          push('number', start);
          continue;
        }
        if (isLetter(c)) {
          while (i < n && isIdentChar(src.charAt(i))) i++;
          if (src.charAt(i) === ':' && src.charAt(i + 1) !== '=') {
            i++;
            push('keyword', start);
          } else {
            push('identifier', start);
          }
          continue;
        }
        if (c === ':') {
          if (src.charAt(i + 1) === '=') {
            i += 2;
            push('assign', start);
            continue;
          }
          i++;
          while (i < n && isIdentChar(src.charAt(i))) i++;
          push('blockArg', start);
          continue;
        }
        if (c === '(' || c === '[' || c === '{') {
          i++;
          push('open', start);
          continue;
        }
        if (c === ')' || c === ']' || c === '}') {
          i++;
          push('close', start);
          continue;
        }
        if (c === '.' || c === ';' || c === '|' || c === '^') {
          i++;
          push('separator', start);
          continue;
        }
        if (BINARY_CHARS.indexOf(c) >= 0) {
          while (i < n && BINARY_CHARS.indexOf(src.charAt(i)) >= 0) i++;
          push('binary', start);
          continue;
        }
        i++; // an unlexable character is skipped rather than aborting the scan
        push('unknown', start);
      }
      return tokens;
    }

    /**
     * How many leading tokens are the method's own PATTERN rather than its body.
     *
     * The pattern is a definition, not a send: opening `Dictionary>>at:put:` from a senders list must
     * not mark `at: key put: value` on the first line as if the method called itself.
     */
    function patternLength(tokens) {
      if (tokens.length === 0) return 0;
      if (tokens[0].kind === 'keyword') {
        var i = 0;
        while (
          tokens[i] &&
          tokens[i].kind === 'keyword' &&
          tokens[i + 1] &&
          tokens[i + 1].kind === 'identifier'
        ) {
          i += 2;
        }
        return i;
      }
      if (tokens[0].kind === 'binary' && tokens[1] && tokens[1].kind === 'identifier') return 2;
      if (tokens[0].kind === 'identifier') return 1;
      return 0;
    }

    /** Which shape of thing `term` is, so the scan knows what to look for. A GemStone global is
     *  capitalised and a selector is not, which makes the two tellable apart without the host having
     *  to say which query produced the term. */
    function termKind(term) {
      if (!term) return null;
      if (term.indexOf(':') >= 0)
        return /^([A-Za-z_][A-Za-z0-9_]*:)+$/.test(term) ? 'keyword' : null;
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(term)) {
        return term.charAt(0) >= 'A' && term.charAt(0) <= 'Z' ? 'global' : 'unary';
      }
      for (var i = 0; i < term.length; i++) {
        if (BINARY_CHARS.indexOf(term.charAt(i)) < 0) return null;
      }
      return 'binary';
    }

    /**
     * The source ranges of every send of `term` in `src`, or null when `term` is not a selector or a
     * global name (the caller then falls back to the plain substring highlight).
     *
     * Keyword sends are found by grouping: the keyword tokens at one bracket depth, uninterrupted by a
     * statement end or a cascade, ARE one send — `dict at: k put: 1` is a single `at:put:` and so
     * matches neither `at:` nor `put:` on its own, while `[...] on: Error do: [...]` is `on:do:` even
     * though its parts sit on different lines.
     */
    // A pivot's target can name several selectors, space-separated (a list the Jasper Assistant
    // showed, e.g. methods sending both size and add:). Null when none of them is a selector.
    function pivotSendRanges(src, target) {
      var all = null;
      var terms = (target || pivotHighlightTerm).split(' ');
      for (var k = 0; k < terms.length; k++) {
        var found = terms[k] ? sendRanges(src, terms[k]) : null;
        if (found) all = (all || []).concat(found);
      }
      if (all)
        all.sort(function (a, b) {
          return a.start - b.start;
        });
      return all;
    }

    function sendRanges(src, term) {
      var kind = termKind(term);
      if (!kind) return null;
      var tokens = lexSmalltalk(src);
      var from = patternLength(tokens);
      var ranges = [];
      if (kind === 'keyword') {
        // One pending run of keyword parts per open bracket, so an inner send never absorbs the parts
        // of the one it sits inside.
        var stack = [[]];
        var flush = function () {
          var run = stack[stack.length - 1];
          if (run.length > 0) {
            var selector = '';
            for (var r = 0; r < run.length; r++) selector += run[r].text;
            if (selector === term) {
              for (var m = 0; m < run.length; m++) ranges.push(run[m]);
            }
            stack[stack.length - 1] = [];
          }
        };
        for (var i = from; i < tokens.length; i++) {
          var t = tokens[i];
          if (t.kind === 'keyword') stack[stack.length - 1].push(t);
          else if (t.kind === 'separator' || t.kind === 'assign') flush();
          else if (t.kind === 'open') {
            stack.push([]);
          } else if (t.kind === 'close') {
            flush();
            if (stack.length > 1) stack.pop();
          }
        }
        while (stack.length > 0) {
          flush();
          stack.pop();
        }
        // Runs close out of document order (an inner send finishes before the outer one it sits in),
        // and the marks have to be laid down left to right.
        ranges.sort(function (a, b) {
          return a.start - b.start;
        });
        return ranges;
      }
      var want = kind === 'binary' ? 'binary' : 'identifier';
      for (var j = from; j < tokens.length; j++) {
        if (tokens[j].kind === want && tokens[j].text === term) ranges.push(tokens[j]);
      }
      return ranges;
    }

    // The ranges worth a mark: non-empty, inside the text, and not overlapping the one before.
    function markableRanges(ranges, length) {
      var out = [];
      var pos = 0;
      for (var i = 0; i < ranges.length; i++) {
        var r = ranges[i];
        if (!r || r.start < pos || r.end <= r.start || r.end > length) continue;
        out.push({ start: r.start, end: r.end });
        pos = r.end;
      }
      return out;
    }

    /** Fill `container` with `text`, wrapping each {start,end} range in <mark>. Ranges must be sorted
     *  and non-overlapping. Returns the first mark (for scroll-into-view) or null. */
    function highlightRanges(container, text, ranges) {
      var first = null;
      var pos = 0;
      for (var i = 0; i < ranges.length; i++) {
        var r = ranges[i];
        if (r.start < pos) continue;
        if (r.start > pos) container.appendChild(doc.createTextNode(text.slice(pos, r.start)));
        var mark = doc.createElement('mark');
        mark.textContent = text.slice(r.start, r.end);
        container.appendChild(mark);
        if (!first) first = mark;
        pos = r.end;
      }
      if (pos < text.length) container.appendChild(doc.createTextNode(text.slice(pos)));
      return first;
    }

    /** Fill `container` with `source`, its focus lines (a trail step's code of interest, whole lines)
     *  wrapped in a highlighted span, and `ranges` marked as highlightRanges does. Answers the span,
     *  to scroll to. */
    function renderWithFocus(container, source, ranges, focus) {
      var from = source.lastIndexOf('\n', focus.start - 1) + 1;
      var to = source.indexOf('\n', focus.end);
      if (to < 0) to = source.length;
      var parts = [
        [0, from, null],
        [from, to, 'focus-lines'],
        [to, source.length, null],
      ];
      var focusEl = null;
      parts.forEach(function (p) {
        if (p[1] <= p[0]) return;
        var span = doc.createElement('span');
        if (p[2]) {
          span.className = p[2];
          focusEl = span;
        }
        var inside = ranges
          .filter(function (r) {
            return r.start >= p[0] && r.end <= p[1];
          })
          .map(function (r) {
            return { start: r.start - p[0], end: r.end - p[0] };
          });
        highlightRanges(span, source.slice(p[0], p[1]), inside);
        container.appendChild(span);
      });
      return focusEl;
    }

    // Fill `container` with `text`, wrapping every occurrence of `term` in <mark> (built from text
    // nodes, never innerHTML). Returns the first mark element (for scroll-into-view) or null — so the
    // preview SHOWS WHERE the query matched (e.g. a Source search for "foo").
    function highlightOccurrences(container, text, term, caseSens) {
      if (!term) {
        container.appendChild(doc.createTextNode(text));
        return null;
      }
      var hay = caseSens ? text : text.toLowerCase();
      var needle = caseSens ? term : term.toLowerCase();
      var first = null;
      var pos = 0;
      var at = hay.indexOf(needle, pos);
      if (at < 0) {
        container.appendChild(doc.createTextNode(text));
        return null;
      }
      while (at >= 0) {
        if (at > pos) container.appendChild(doc.createTextNode(text.slice(pos, at)));
        var mark = doc.createElement('mark');
        mark.textContent = text.slice(at, at + needle.length);
        container.appendChild(mark);
        if (!first) first = mark;
        pos = at + needle.length;
        at = hay.indexOf(needle, pos);
      }
      if (pos < text.length) container.appendChild(doc.createTextNode(text.slice(pos)));
      return first;
    }

    // Render the sticky references/senders list into the preview pane (referencesInPreview mode). The
    // left search list is untouched; a row expands inline to show its source (Ctrl+Enter / double-
    // click opens it in a real editor).
    function showRefPreview(title, refRows, highlightTerm) {
      if (previewTimer) {
        clearTimeout(previewTimer);
        previewTimer = null;
      }
      // The references list lives in this pane, so asking for references while the pane is hidden
      // would be a gesture with no visible result. Treat the request as intent to see the pane and
      // switch it back on (the toggle updates, so it doesn't look like a glitch).
      if (!previewEnabled) setPreviewEnabled(true);
      previewMode = 'refs';
      refHighlightTerm = highlightTerm || '';
      previewEl.textContent = '';
      if (title) {
        var h = doc.createElement('div');
        h.className = 'preview-title';
        h.textContent = title;
        previewEl.appendChild(h);
      }
      var list = refRows || [];
      if (list.length === 0) {
        var empty = doc.createElement('div');
        empty.className = 'preview-empty';
        empty.textContent = 'No references';
        previewEl.appendChild(empty);
      } else {
        var ul = doc.createElement('ul');
        ul.className = 'preview-list';
        for (var i = 0; i < list.length; i++) ul.appendChild(makeRefRow(list[i]));
        previewEl.appendChild(ul);
      }
      previewEl.classList.add('has-content');
      previewEl.scrollTop = 0;
      refreshRefIndicator();
    }

    function makeRefRow(row) {
      var item = doc.createElement('li');
      item.className = 'preview-ref-item';

      var header = doc.createElement('div');
      header.className = 'preview-ref';
      header.setAttribute('data-ref-id', String(row.id));
      header.setAttribute('tabindex', '0'); // focusable so Tab from the field can dive into the list

      var twisty = doc.createElement('span');
      twisty.className = 'twisty';
      twisty.textContent = JasperSymbols.collapsed;
      header.appendChild(twisty);

      var label = doc.createElement('span');
      label.className = 'label';
      renderLabel(label, row.label, row.ranges);
      header.appendChild(label);

      if (row.description) {
        var desc = doc.createElement('span');
        desc.className = 'desc';
        desc.textContent = row.description;
        header.appendChild(desc);
      }

      var src = doc.createElement('pre');
      src.className = 'preview-ref-src';
      src.style.display = 'none';

      item.appendChild(header);
      item.appendChild(src);

      (function (refId) {
        // Click toggles the inline source (EI Meta-tab feel); double-click opens a real editor.
        header.addEventListener('click', function () {
          toggleExpand(refId);
        });
        header.addEventListener('dblclick', function () {
          pendingEnter = null;
          post('openReference', { refId: refId });
        });
      })(row.id);
      return item;
    }

    function refItems() {
      return previewEl.querySelectorAll('.preview-ref');
    }

    function refHeaderFor(refId) {
      return previewEl.querySelector('.preview-ref[data-ref-id="' + refId + '"]');
    }

    // Expand/collapse a reference row's inline source, lazily asking the host for it the first time.
    function toggleExpand(refId) {
      var header = refHeaderFor(refId);
      if (!header) return;
      var src = header.parentNode.querySelector('.preview-ref-src');
      var twisty = header.querySelector('.twisty');
      if (src.style.display === 'none') {
        src.style.display = '';
        if (twisty) twisty.textContent = JasperSymbols.expanded;
        if (!src.getAttribute('data-loaded') && !src.getAttribute('data-loading')) {
          src.textContent = '…';
          src.setAttribute('data-loading', '1');
          post('previewReference', { refId: refId });
        }
      } else {
        src.style.display = 'none';
        if (twisty) twisty.textContent = JasperSymbols.collapsed;
      }
    }

    // Fill an expanded row's source (host reply), marking where the symbol the list is references OF
    // is actually SENT (or, for a class reference, named) — see sendRanges. A term that is neither a
    // selector nor a global name falls back to the plain substring highlight, which is still the
    // right answer for a free-text preview.
    function fillReferenceSource(refId, source) {
      var header = refHeaderFor(refId);
      if (!header) return;
      var src = header.parentNode.querySelector('.preview-ref-src');
      var text = source || '';
      src.textContent = '';
      var ranges = sendRanges(text, refHighlightTerm);
      if (ranges) highlightRanges(src, text, ranges);
      else highlightOccurrences(src, text, refHighlightTerm, caseSensitive);
      src.removeAttribute('data-loading');
      // None read (it failed): expanding the row again tries again.
      if (text) src.setAttribute('data-loaded', '1');
    }

    // Keyboard handling while a reference row has focus: arrow through the list, open the focused one,
    // and hand focus back to the search field at the top / on Escape / on Shift+Tab.
    function handleRefKey(ev) {
      var items = refItems();
      if (!items.length) return;
      var cur = -1;
      for (var i = 0; i < items.length; i++) {
        if (items[i] === ev.target) {
          cur = i;
          break;
        }
      }
      switch (ev.key) {
        case 'ArrowDown':
          ev.preventDefault();
          items[Math.min(items.length - 1, cur + 1)].focus();
          break;
        case 'ArrowUp':
          ev.preventDefault();
          if (cur <= 0) inputEl.focus();
          else items[cur - 1].focus();
          break;
        case 'ArrowLeft':
          // Left is "back to the results": return to the search field, where Up/Down drive the left
          // list. The refs list stays visible until a new selection/typing dismisses it.
          ev.preventDefault();
          inputEl.focus();
          break;
        case 'Enter':
        case ' ':
        case 'Spacebar': {
          // Enter/Space toggles the inline source; Ctrl/Cmd+Enter opens it in a real editor instead.
          ev.preventDefault();
          var rid = Number(ev.target.getAttribute('data-ref-id'));
          if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey))
            post('openReference', { refId: rid });
          else toggleExpand(rid);
          break;
        }
        case 'Escape':
          ev.preventDefault();
          inputEl.focus(); // back to the field, list left open
          break;
        case 'Tab':
          if (ev.shiftKey) {
            ev.preventDefault();
            inputEl.focus();
          }
          break;
      }
    }

    // `matches` are a regex hit's matches ({start, end} into `source`, in order); they are marked
    // instead of the typed text, which for a regex is not text to look for.
    function showPreview(source, title, matches, focus) {
      previewMode = 'source';
      refreshRefIndicator();
      previewEl.textContent = '';
      if (!source) {
        clearPreview();
        return;
      }
      if (title) {
        var h = doc.createElement('div');
        h.className = 'preview-title';
        h.textContent = title;
        previewEl.appendChild(h);
      }
      var pre = doc.createElement('pre');
      pre.className = 'preview-src';
      // Two different questions share this pane. An ordinary search asks "where does what I typed
      // appear", and a literal match is the right answer. A references PIVOT asks "where is this
      // sent", and the typed text cannot answer it — the box holds the selector as a selector
      // (`on:do:`), which no source ever spells that way. So while pivoted the pane marks the send,
      // exactly as an expanded row does in the sticky-list mode (see sendRanges).
      var firstHit;
      // A trail step marks the sends that lead to the next steps, in place of the list's target.
      var rowTarget = rows[activeIndex] && rows[activeIndex].highlightTerm;
      var target = rowTarget || pivotHighlightTerm;
      var pivotRanges = target ? pivotSendRanges(source, target) : null;
      if (focus && focus.end <= source.length)
        firstHit = renderWithFocus(pre, source, pivotRanges || [], focus);
      else if (pivotRanges) firstHit = highlightRanges(pre, source, pivotRanges);
      else if (Array.isArray(matches) && matches.length)
        firstHit = highlightRanges(pre, source, markableRanges(matches, source.length));
      else firstHit = highlightOccurrences(pre, source, previewTerm(), caseSensitive);
      previewEl.appendChild(pre);
      previewEl.classList.add('has-content');
      // Bring the first match into view so a Source hit deep in a long method is visible without
      // hunting; fall back to the top when there's no match.
      if (firstHit && firstHit.scrollIntoView) firstHit.scrollIntoView({ block: 'center' });
      else previewEl.scrollTop = 0;
    }

    // Each word of the search marked in `text`, so a description match shows why the row matched.
    function highlightWords(container, text) {
      var hay = caseSensitive ? text : text.toLowerCase();
      var words = previewTerm().split(/\s+/);
      var ranges = [];
      for (var w = 0; w < words.length; w++) {
        var needle = caseSensitive ? words[w] : words[w].toLowerCase();
        if (!needle) continue;
        for (var at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length))
          ranges.push({ start: at, end: at + needle.length });
      }
      ranges.sort(function (a, b) {
        return a.start - b.start || b.end - a.end;
      });
      highlightRanges(container, text, markableRanges(ranges, text.length));
    }

    function settingLine(label, value) {
      var line = doc.createElement('div');
      line.className = 'setting-line';
      var name = doc.createElement('span');
      name.className = 'setting-label';
      name.textContent = label;
      var code = doc.createElement('code');
      code.textContent = value;
      line.appendChild(name);
      line.appendChild(code);
      return line;
    }

    /** A selected setting: its Settings-page title and key, its value and where that is set, the
     *  default when it differs, the description, every fixed choice, and any deprecation. */
    function showSettingPreview(setting) {
      previewMode = 'source';
      refreshRefIndicator();
      previewEl.textContent = '';
      if (!setting) {
        clearPreview();
        return;
      }
      var title = doc.createElement('div');
      title.className = 'preview-title';
      title.textContent = (setting.section ? setting.section + ' › ' : '') + setting.title;
      previewEl.appendChild(title);
      var key = doc.createElement('div');
      key.className = 'setting-key';
      highlightWords(key, setting.key);
      previewEl.appendChild(key);
      if (setting.deprecationMessage) {
        var dep = doc.createElement('div');
        dep.className = 'setting-deprecated';
        dep.textContent = 'Deprecated: ' + setting.deprecationMessage;
        previewEl.appendChild(dep);
      }
      var value = settingLine('Value', setting.value);
      var source = doc.createElement('span');
      source.className = 'setting-source';
      source.textContent = setting.source + (setting.modified ? ' · Modified' : '');
      value.appendChild(source);
      previewEl.appendChild(value);
      if (setting.modified) previewEl.appendChild(settingLine('Default', setting.defaultValue));
      if (setting.description) {
        var desc = doc.createElement('p');
        desc.className = 'setting-desc';
        highlightWords(desc, setting.description);
        previewEl.appendChild(desc);
      }
      if (setting.options && setting.options.length) {
        var list = doc.createElement('ul');
        list.className = 'setting-options';
        for (var o = 0; o < setting.options.length; o++) {
          var opt = setting.options[o];
          var li = doc.createElement('li');
          if (opt.current) li.className = 'current';
          var v = doc.createElement('code');
          v.textContent = opt.value;
          li.appendChild(v);
          if (opt.current) li.appendChild(doc.createTextNode(' (current)'));
          if (opt.description) {
            li.appendChild(doc.createTextNode(' — '));
            var d = doc.createElement('span');
            highlightWords(d, opt.description);
            li.appendChild(d);
          }
          list.appendChild(li);
        }
        previewEl.appendChild(list);
      }
      var hint = doc.createElement('div');
      hint.className = 'preview-empty';
      hint.textContent = 'Enter or double-click opens it on the Settings page.';
      previewEl.appendChild(hint);
      previewEl.classList.add('has-content');
      previewEl.scrollTop = 0;
    }

    function setSettingsOnly(on) {
      if (typeof on !== 'boolean') return;
      settingsOnly = on;
      if (on) doc.body.classList.add('settings-only');
      else doc.body.classList.remove('settings-only');
    }

    // Re-apply the search-term highlight to the source preview ALREADY on screen, against the current
    // query + case setting, without waiting for a fresh host round-trip. Changing the term (or the
    // case toggle) changes only what should be highlighted, not the shown source — so the blue match
    // marks must track the field immediately. Otherwise the old highlight lingers for the whole
    // debounce + fetch window, and when the active row is unchanged the host replies with identical
    // source, so nothing ever forces a visual refresh and the stale marks persist. The
    // preview's textContent reconstructs the original source (its <mark>s only wrap substrings of it),
    // so we can recompute in place with no state kept.
    function rehighlightSourcePreview() {
      // A regex preview marks the stone's match, not the typed text; typing leaves it as it is.
      if (previewMode !== 'source' || regexOn) return;
      var pre = previewEl.querySelector('.preview-src');
      if (!pre) return;
      var source = pre.textContent || '';
      pre.textContent = '';
      highlightOccurrences(pre, source, previewTerm(), caseSensitive);
    }

    /**
     * Wipe the panel back to an empty search: no query, no results, no references list, no preview, no
     * error banner, scope back to All.
     *
     * Sent by the host as `reset` when the session under the search changes, or the last session logs
     * out. Everything on screen was read out of the session just left, and a stale row still LOOKS
     * live — activating one would open a document against the session that is now current — so an empty
     * panel is the honest state until the new session's engine has primed (issue #517).
     */
    function resetView() {
      cancelPendingQuery();
      // Nothing from the session just left is still coming, and an Enter meant for it must not open
      // whatever the new session shows first.
      pendingEnter = null;
      queryOut = false;
      shownTerm = undefined;
      if (previewTimer) {
        clearTimeout(previewTimer);
        previewTimer = null;
      }
      inputEl.value = '';
      updateClearVisibility();
      setError('');
      setNotice('');
      regexPending = false;
      setBreadcrumb('', '');
      refHighlightTerm = '';
      pivotHighlightTerm = '';
      scrollResetPending = true;
      // Scope belongs to the engine, and the replacement engine starts at All — so reflect that rather
      // than leaving the departed session's tab lit.
      renderTabs(lastCategories, null);
      // Clears the list, the preview, the footer and the references chip in one pass.
      renderResults({
        rows: [],
        shownCount: 0,
        hasMore: false,
        exact: false,
        truncations: [],
        pivot: false,
      });
      setBusy(false);
    }

    // A search waiting for a user's run shows a progress bar across the top of the results.
    function setWaiting(on) {
      const bar = doc.getElementById('waitbar');
      if (bar) bar.hidden = !on;
    }

    function setBusy(on) {
      if (on) doc.body.classList.add('busy');
      else doc.body.classList.remove('busy');
    }

    function setError(message) {
      if (!errorEl) return;
      errorEl.textContent = message || '';
      // Explicit 'block' (not '') for the same reason as the breadcrumb: the stylesheet hides #error
      // with `display: none`, so clearing the inline style fell back to that and the in-panel error
      // banner never showed. (Errors also toast, so this is a second, in-context layer.)
      errorEl.style.display = message ? 'block' : 'none';
    }

    /**
     * "Not searched here: Source · Literals · Class Categories · Settings — click one to search it", under
     * the field while the All scope is active and something is typed.
     *
     * Those scopes are `explicitOnly`, so `providersInScope` drops them under All — the search
     * genuinely never runs them. Nothing said so, which makes an All-scope "no results" identical to
     * "not in the image": search `no such element` under All and you get nothing, click Source and you
     * get four hits. The scope names are buttons, so the fix names the problem AND is the
     * one-click way out of it.
     *
     * With one scope selected the line says instead what the match algorithm does there (the scope's
     * `matchRule`), including that it has no effect, since the chip is one control across every scope.
     *
     * Silent during a references pivot: the rows there are a fixed list of senders already fetched
     * from the stone, not a search, so nothing is being "not searched". Worse, each scope name is a
     * button that would start a fresh search and discard the pivot — so the hint would both mislead and
     * invite an unwarned-for exit. (This mirrors the placeholder, which `resultsMessage` already blanks
     * for a pivot via `placeholderFor(view.pivot ? null : …)`.)
     *
     * But it deliberately STAYS in the references-*preview* mode (`referencesInPreview` on, the default),
     * where the left list is still the real All-scope search and only the right pane shows the refs — so
     * `inPivot` is false. There the first reason above no longer applies (the rows genuinely are a search
     * that skipped these scopes), so the warning is true and worth keeping. Clicking a scope does discard
     * the sticky preview just as silently as it would drop a pivot, but that ephemeral preview is a
     * smaller loss than suppressing an accurate "not searched here" warning on a live search — so only
     * the full-list pivot suppresses the hint, not the preview.
     */
    function updateScopeHint() {
      if (!scopeHintEl) return;
      if (settingsOnly) {
        scopeHintEl.textContent =
          "Not logged in: only Jasper's settings can be searched. Log in to search your code.";
        scopeHintEl.style.display = 'block';
        return;
      }
      var heavy = [];
      for (var i = 0; i < lastCategories.length; i++) {
        if (lastCategories[i].explicitOnly) heavy.push(lastCategories[i]);
      }
      var typed = inputEl.value.trim().length > 0;
      var scope = currentScope();
      if (!inPivot && typed && scope) {
        var rule = matchRuleText(scope);
        scopeHintEl.textContent = rule;
        scopeHintEl.style.display = rule ? 'block' : 'none';
        return;
      }
      // The skipped-scopes list: only under All, and only if any heavy scope is enabled at all — a
      // user who disabled them via `categories` is not missing anything.
      var show = !inPivot && lastScopeId === null && typed && heavy.length > 0;
      if (!show) {
        scopeHintEl.textContent = '';
        scopeHintEl.style.display = 'none';
        return;
      }
      scopeHintEl.textContent = '';
      scopeHintEl.appendChild(doc.createTextNode('Not searched here: '));
      for (var h = 0; h < heavy.length; h++) {
        if (h > 0) scopeHintEl.appendChild(doc.createTextNode(' · '));
        scopeHintEl.appendChild(scopeHintLink(heavy[h]));
      }
      scopeHintEl.appendChild(doc.createTextNode(' — click one to search it'));
      scopeHintEl.style.display = 'block';
    }

    function matchRuleText(scope) {
      if (regexOn) return 'A regular expression search ignores the match algorithm.';
      var rule = scope.matchRule;
      return typeof rule === 'string' ? rule : (rule && rule[matchMode]) || '';
    }

    /** One clickable scope name inside the hint; switching scope re-runs the term that's already typed. */
    function scopeHintLink(cat) {
      var b = doc.createElement('button');
      b.type = 'button';
      b.textContent = cat.label;
      b.title = cat.searchHint || 'Search ' + cat.label.toLowerCase();
      b.addEventListener('click', function () {
        scopeTo(cat.id);
      });
      return b;
    }

    function setBreadcrumb(title, hint) {
      if (!breadcrumbEl) return;
      breadcrumbEl.textContent = title || '';
      // The exit hint is a quieter aside than the title it follows, so it gets its own element to dim
      // rather than being concatenated into the breadcrumb text. No hint (a host that offers no way
      // out, or no pivot at all) simply leaves the title standing alone.
      if (title && hint) {
        var hintEl = doc.createElement('span');
        hintEl.className = 'crumb-hint';
        hintEl.textContent = hint;
        breadcrumbEl.appendChild(hintEl);
      }
      // Explicit 'block' (not '') — the stylesheet hides #breadcrumb with `display: none`, and clearing
      // the inline style falls BACK to that rule, so a bare '' left the breadcrumb permanently hidden.
      breadcrumbEl.style.display = title ? 'block' : 'none';
    }

    // Show the references-mode chip (styled like the case toggle) whenever the panel is displaying
    // references/senders — the classic list pivot OR the sticky preview-pane list — so
    // it is obvious you are in a references view. Hidden the rest of the time.
    function refreshRefIndicator() {
      if (!refIndicatorEl) return;
      var on = inPivot || previewMode === 'refs';
      refIndicatorEl.style.display = on ? 'inline-block' : 'none';
      refIndicatorEl.setAttribute('aria-pressed', on ? 'true' : 'false');
    }

    function setCase(on) {
      caseSensitive = !!on;
      if (on) caseEl.classList.add('active');
      else caseEl.classList.remove('active');
      caseEl.setAttribute('aria-pressed', on ? 'true' : 'false');
      caseEl.title = on ? 'Case-sensitive matching: ON' : 'Case-sensitive matching: OFF';
      caseEl.setAttribute('aria-label', caseEl.title);
    }

    function setPin(on) {
      if (!pinEl) return;
      if (on) pinEl.classList.add('active');
      else pinEl.classList.remove('active');
      pinEl.setAttribute('aria-pressed', on ? 'true' : 'false');
      pinEl.title = on
        ? 'Pinned open — click to let it close on focus-out'
        : 'Keep GemStone Search open (pin to a tab)';
    }

    function updateClearVisibility() {
      if (clearEl) clearEl.style.display = inputEl.value.length ? '' : 'none';
    }

    // ── Input + keyboard ────────────────────────────────────────────
    inputEl.addEventListener('input', function () {
      scrollResetPending = true; // a new query starts the list at the top
      // The rows on screen are no longer for what is in the box. Set here, not when the host replies,
      // so an Enter typed before that reply searches rather than opening a row of the old pattern.
      if (regexOn) regexPending = true;
      previewMode = 'source'; // typing dismisses a sticky references list
      updateClearVisibility();
      // Track the field immediately: the hint depends on whether anything is typed, so waiting for the
      // debounced reply would leave it a keystroke behind.
      updateScopeHint();
      rehighlightSourcePreview(); // clear/refresh the stale blue match marks now, not on the fetch
      pendingEnter = null;
      sendQueryDebounced(inputEl.value);
    });

    // Bound to the whole document, NOT just the search field: in a WebviewView the field's focus is
    // easily lost (clicking Load More, the case chip, a row, or opening a result), and a handler tied
    // to the input would then go silent while the mouse-driven buttons kept working. At the document
    // level the shortcuts fire whenever the panel has focus, wherever it sits.
    doc.addEventListener('keydown', function (ev) {
      // Any other way of leaving or acting replaces an Enter still waiting for its results.
      if (ev.key === 'Escape' || (ev.key === 'Enter' && (ev.altKey || ev.shiftKey))) {
        pendingEnter = null;
      }
      // An open scope menu takes Escape first: closing the menu must not also close the panel (or,
      // in the docked host, throw focus back to the editor) — one Escape, one dismissal.
      if (ev.key === 'Escape' && scopeMenuOpen()) {
        ev.preventDefault();
        setScopeMenuOpen(false);
        inputEl.focus();
        return;
      }
      // While the references list is open: keys land on it, and Tab from the field dives into it
      // (rather than tabbing to the clear/case buttons).
      if (previewMode === 'refs' && previewEl.contains(ev.target)) {
        handleRefKey(ev);
        return;
      }
      if (ev.key === 'Tab' && !ev.shiftKey && previewMode === 'refs' && ev.target === inputEl) {
        var firstRef = refItems()[0];
        if (firstRef) {
          ev.preventDefault();
          firstRef.focus();
        }
        return;
      }
      // Tab / Shift+Tab from the field cycles the scope tabs (the JetBrains gesture) — but
      // not while a references list is open (there Tab dives into the list, handled just above / by the
      // pivot) and not with Ctrl/Alt/Cmd held (leave those to VS Code / the OS).
      if (
        ev.key === 'Tab' &&
        ev.target === inputEl &&
        previewMode !== 'refs' &&
        !inPivot &&
        // Regex leaves only Source to search, so there is nothing to cycle to.
        !regexOn &&
        !ev.ctrlKey &&
        !ev.altKey &&
        !ev.metaKey
      ) {
        ev.preventDefault();
        cycleScope(ev.shiftKey ? -1 : 1);
        return;
      }
      var onButton = ev.target && ev.target.tagName === 'BUTTON';
      switch (ev.key) {
        case 'ArrowDown':
          ev.preventDefault();
          setActive(nextShownRow(1));
          break;
        case 'ArrowUp':
          ev.preventDefault();
          setActive(nextShownRow(-1));
          break;
        case 'Enter': {
          // A plain Enter on a focused button is its own click (Load More, case, pin…) — leave it be.
          if (onButton && !ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) break;
          // Regex searches run on Enter: in the field, a plain Enter searches unless the rows already
          // answer the pattern in the box, in which case it opens the active one as usual.
          if (
            regexOn &&
            ev.target === inputEl &&
            !ev.altKey &&
            !ev.ctrlKey &&
            !ev.metaKey &&
            !ev.shiftKey &&
            (regexPending || activeRowId() === null)
          ) {
            ev.preventDefault();
            cancelPendingQuery();
            if (!inputEl.value.trim()) break;
            scrollResetPending = true;
            setBusy(true);
            setNotice(REGEX_SEARCHING_NOTICE, false);
            post('submit', { value: inputEl.value });
            break;
          }
          // Ctrl/Cmd+Enter opens beside (keeps the Spotter visible); Alt+Enter shows references (in
          // the preview pane, or — flag off — as the classic list pivot); Shift+Enter selects the
          // result in the Testing view, for a test class or test method.
          if (!ev.altKey && !ev.shiftKey) {
            ev.preventDefault();
            activateWhenAnswered(ev.ctrlKey || ev.metaKey);
            break;
          }
          var id = activeRowId();
          if (id === null) break;
          ev.preventDefault();
          if (ev.altKey) requestReferences(id);
          else post('revealTest', { id: id });
          break;
        }
        case 'ArrowLeft':
          // Only steal Left as "back" when pivoted AND the caret is at the field start, so normal
          // cursor movement inside the query is undisturbed (field-focused only).
          if (
            inPivot &&
            doc.activeElement === inputEl &&
            inputEl.selectionStart === 0 &&
            inputEl.selectionEnd === 0
          ) {
            ev.preventDefault();
            scrollResetPending = true;
            post('back');
          }
          break;
        case 'ArrowRight':
          // Right dives into an open references list (mirror of Left, which comes back). Only when the
          // caret is at the END of the field, so normal in-field cursor movement is undisturbed.
          if (
            previewMode === 'refs' &&
            ev.target === inputEl &&
            inputEl.selectionStart === inputEl.value.length &&
            inputEl.selectionEnd === inputEl.value.length
          ) {
            var firstOnRight = refItems()[0];
            if (firstOnRight) {
              ev.preventDefault();
              firstOnRight.focus();
            }
          }
          break;
        case 'Escape':
          ev.preventDefault();
          if (inPivot) {
            scrollResetPending = true;
            post('back');
          } else post('close');
          break;
      }
    });

    if (askBtn) {
      askBtn.addEventListener('click', function () {
        askAboutPicked(askBtn);
      });
    }

    if (clearEl) {
      clearEl.addEventListener('click', function () {
        inputEl.value = '';
        scrollResetPending = true;
        updateClearVisibility();
        updateScopeHint(); // nothing typed = nothing being skipped, so drop the hint at once
        // Deliberately NOT debounced, and it cancels any pending keystroke search: clearing is a
        // single decisive gesture, not typing, so making the user wait for a timer would feel broken —
        // and a keystroke queued a moment earlier must not land after the clear and refill the list.
        cancelPendingQuery();
        pendingEnter = null;
        sendQuery('');
        inputEl.focus();
      });
    }

    caseEl.addEventListener('click', function () {
      scrollResetPending = true;
      // The engine runs a regex search that was showing again under the new case.
      if (regexOn && !regexPending && inputEl.value.trim()) {
        setBusy(true);
        setNotice(REGEX_SEARCHING_NOTICE, false);
      }
      post('toggleCase');
      inputEl.focus();
    });

    if (regexEl) {
      regexEl.addEventListener('click', function () {
        scrollResetPending = true;
        cancelPendingQuery();
        post('toggleRegex');
        inputEl.focus();
      });
    }

    if (refreshEl) {
      // An explicit reload of the cached corpora (classes / dictionaries / globals) plus a re-run of
      // whatever is in the field. Deliberately keeps the query: you press this BECAUSE you want the
      // same search answered against the current state of the image. The host clears the busy flag by
      // sending the fresh results — or, if a newer call superseded this one, a bare `busy: false`.
      refreshEl.addEventListener('click', function () {
        setBusy(true);
        post('refresh');
        inputEl.focus();
      });
    }

    if (previewToggleEl) {
      previewToggleEl.addEventListener('click', function () {
        setPreviewEnabled(!previewEnabled);
        inputEl.focus();
      });
    }

    if (scopeFilterEl) {
      scopeFilterEl.addEventListener('click', function (ev) {
        ev.stopPropagation(); // else the document handler below closes it in the same click
        setScopeMenuOpen(!scopeMenuOpen());
      });
    }

    if (matchModeEl) {
      matchModeEl.addEventListener('click', function () {
        scrollResetPending = true; // a different algorithm is a different answer — start at the top
        post('setMatchMode', { mode: nextMatchMode() });
        inputEl.focus();
      });
    }

    // Click anywhere else dismisses the scope menu (standard menu behaviour; the menu's own clicks
    // stop propagation so toggling several scopes in a row keeps it open).
    doc.addEventListener('click', function (ev) {
      if (!scopeMenuOpen()) return;
      if (scopeFilterMenuEl && scopeFilterMenuEl.contains(ev.target)) return;
      setScopeMenuOpen(false);
    });

    if (pinEl) {
      pinEl.addEventListener('click', function () {
        post('togglePin');
        inputEl.focus();
      });
    }

    if (refIndicatorEl) {
      // Clicking the references chip exits the references view: for the classic list pivot that means
      // `back` (restore the prior search); for the sticky preview-pane list it means re-selecting the
      // active row so its source preview replaces the refs list. Either way the chip then hides.
      refIndicatorEl.addEventListener('click', function () {
        if (inPivot) {
          scrollResetPending = true;
          post('back');
        } else if (previewMode === 'refs') {
          setActive(activeIndex);
        }
        inputEl.focus();
      });
    }

    if (loadMoreEl) {
      loadMoreEl.addEventListener('click', function () {
        post('loadMore');
        inputEl.focus();
      });
    }
    if (loadAllEl) {
      loadAllEl.addEventListener('click', function () {
        post('loadAll');
        inputEl.focus();
      });
    }

    // Suppress the native Cut/Copy/Paste menu over the results list. A row there is
    // a place to go, not text to edit, so all three entries are inert on one — and
    // being the only menu offered, they read as the whole of what a right-click can
    // do with a result. The PREVIEW pane and the query box keep theirs: the preview
    // is source you may well want to copy out, and the box is a text field. Same
    // split the Inspector draws between its Meta tab and its Definition/Comment
    // sub-tabs, and the same one-liner the Actions & Navigation pane uses.
    // A Settings row is the exception: it has a menu of its own (its data-vscode-context).
    // Assistant Results offers its own menu on a row instead: the row's name to copy, and Ask
    // about this, for the rows picked (the right-clicked one, unless it is among them).
    resultsEl.addEventListener('contextmenu', function (ev) {
      var target = ev.target;
      if (target && target.closest && target.closest('[data-vscode-context]')) return;
      ev.preventDefault();
      if (!multiPick) return;
      var li = ev.target.closest ? ev.target.closest('[data-id]') : null;
      var idx = li ? rows.indexOf(li) : -1;
      if (idx < 0) return hideRowMenu();
      if (picked.indexOf(idx) < 0) {
        chosen = true;
        coachClosed = false;
        setActive(idx);
      }
      showRowMenu(ev.clientX, ev.clientY);
    });

    var rowMenu = null;
    function hideRowMenu() {
      if (rowMenu) rowMenu.hidden = true;
    }
    function showRowMenu(x, y) {
      if (!rowMenu) {
        rowMenu = doc.createElement('div');
        rowMenu.id = 'rowMenu';
        rowMenu.setAttribute('role', 'menu');
        doc.body.appendChild(rowMenu);
        doc.addEventListener('mousedown', function (ev) {
          if (!rowMenu.contains(ev.target)) hideRowMenu();
        });
        doc.addEventListener('keydown', function (ev) {
          if (ev.key === 'Escape') hideRowMenu();
        });
        doc.defaultView.addEventListener('blur', hideRowMenu);
      }
      var n = picked.length;
      rowMenu.textContent = '';
      [
        ['copyName', n > 1 ? 'Copy ' + n + ' names' : 'Copy name'],
        ['askAbout', n > 1 ? 'Ask about ' + n : 'Ask about this'],
      ].forEach(function (item) {
        var b = doc.createElement('button');
        b.type = 'button';
        b.setAttribute('data-action', item[0]);
        b.textContent = item[1];
        b.addEventListener('click', function () {
          hideRowMenu();
          if (item[0] === 'askAbout') askAboutPicked(rows[picked[0]]);
          else post(item[0], { ids: pickedIds() });
        });
        rowMenu.appendChild(b);
      });
      rowMenu.hidden = false;
      var win = doc.defaultView;
      rowMenu.style.left =
        Math.max(0, Math.min(x, win.innerWidth - rowMenu.offsetWidth - 4)) + 'px';
      rowMenu.style.top =
        Math.max(0, Math.min(y, win.innerHeight - rowMenu.offsetHeight - 4)) + 'px';
    }

    // Ask about this, on text selected in the rows or the preview: the row it is in, or the one
    // the preview shows, goes with the question.
    var ask = doc.defaultView.JasperAskPopup
      ? doc.defaultView.JasperAskPopup.wire(doc, vscode, {
          button: false,
          scope: doc.getElementById('body'),
          context: function (node) {
            var e = node && (node.nodeType === 1 ? node : node.parentElement);
            var rowEl = e && e.closest('#results [data-id]');
            var id = rowEl ? Number(rowEl.getAttribute('data-id')) : activeRowId();
            return id === null ? {} : { row: id };
          },
        })
      : null;
    /** Open the Ask pop-up under `anchor`, about the picked rows. */
    function askAboutPicked(anchor) {
      if (!ask || !picked.length || !rows[picked[0]]) return;
      var name =
        picked.length > 1
          ? picked.length + ' rows'
          : rows[picked[0]].textContent.trim().replace(/\s+/g, ' ').slice(0, 60);
      var r = anchor.getBoundingClientRect();
      ask.openAbout({ rows: pickedIds() }, name, r.left, r.bottom + 6);
    }

    doc.defaultView.addEventListener('message', onMessage);
    // Leaving the panel gives up a waiting Enter, so late results don't open a row and pull focus
    // back from wherever the user went.
    doc.defaultView.addEventListener('blur', function () {
      pendingEnter = null;
    });

    // The real state arrives with the host's first message; until then a hover still says what these do.
    setCase(caseSensitive);
    setMatchMode(matchMode);
    post('ready');
    // The host grows the panel to fit results it shows on another's behalf (the Jasper Assistant),
    // and can only tell how tall the pane is from here.
    post('viewHeight', { px: doc.defaultView.innerHeight });
    doc.defaultView.addEventListener('resize', function () {
      post('viewHeight', { px: doc.defaultView.innerHeight });
    });
    inputEl.focus();

    return {
      // Exposed for tests.
      renderResults: renderResults,
      renderTabs: renderTabs,
      onMessage: onMessage,
      setActive: setActive,
      activeRowId: activeRowId,
      rowCount: function () {
        return rows.length;
      },
      // Preview toggle and All-scope filter.
      setPreviewEnabled: setPreviewEnabled,
      previewEnabled: function () {
        return previewEnabled;
      },
      setScopeMenuOpen: setScopeMenuOpen,
      scopeMenuOpen: scopeMenuOpen,
      excludedFromAll: function () {
        return excludedFromAll.slice();
      },
      matchMode: function () {
        return matchMode;
      },
      settingsOnly: function () {
        return settingsOnly;
      },
    };
  }

  var root = typeof globalThis !== 'undefined' ? globalThis : window;
  root.OmniSearchView = { wire: wire };

  // In the live webview, bootstrap against the real vscode API. In tests, acquireVsCodeApi is
  // undefined, so the module just exposes `wire`.
  if (typeof acquireVsCodeApi === 'function') {
    wire(document, acquireVsCodeApi());
  }
})();
