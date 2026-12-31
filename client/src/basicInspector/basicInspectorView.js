/**
 * Rendering for the basic tabbed Inspector's webview.
 *
 * Like millerColumns.js / debuggerView.js, this is read at runtime via
 * fs.readFileSync and injected as a <script> tag — it is NOT compiled into the
 * bundle. It lives in its own file so its display decisions can be unit-tested
 * in jsdom (see basicInspectorView.test.ts) instead of being trapped in the
 * inline webview <script>.
 *
 * The split with millerColumns.js: that module owns the column STRIP — order,
 * additive insert-right drilling, independent close, focus→title, width. This
 * module owns what is drawn INSIDE a column — the tab bar, the tables, paging,
 * the evaluation pane, the inline editor, the context menu — plus the per-column
 * history that Back and Forward walk.
 *
 * Exposed as the global `BasicInspectorView`.
 */
(function () {
  var strip, ctxMenu, methodCtxMenu, headerCtxMenu, statusLine, vscode, PAGE_SIZE, Columns;
  var ctxTarget = null; // rowContext() of the row right-clicked, plus `selection`: the rows it acts on
  var methodCtxTarget = null; // { oop, selector, isMeta } — the Meta tab's selector rows
  var bookmarks; // the header's bookmark button (webview/columnBookmarks.js)
  var headerCtxTarget = null; // { text, what } for Copy, plus the column's { oop, label }

  // ── Small helpers ─────────────────────────

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function post(msg) {
    vscode.postMessage(msg);
  }

  /**
   * Which tabs an object gets, derived purely from its header. A tab never
   * appears for structure the object doesn't have, so an empty tab is never
   * something the user has to click to discover.
   *
   * Print, Meta and Evaluate are unconditional: every object can be printed, has
   * a class, and can be the receiver of an expression.
   */
  function tabsFor(header) {
    var tabs = [];
    if (!header) return [{ id: 'print', label: 'Print' }];
    // An empty collection the user can add to still gets its tab: that is
    // where Add is.
    var growable = header.writable !== false;
    if (header.namedSize > 0 || header.dynamicCount > 0) tabs.push({ id: 'slots', label: 'Slots' });
    if (header.isDictionary && (header.entryCount > 0 || (growable && header.addKind === 'entry')))
      tabs.push({ id: 'entries', label: 'Entries' });
    if (
      !header.isDictionary &&
      (header.itemCount > 0 || (growable && header.addKind === 'element'))
    )
      tabs.push({ id: 'items', label: 'Items' });
    if (header.isBytes) tabs.push({ id: 'bytes', label: 'Bytes' });
    tabs.push({ id: 'print', label: 'Print' });
    tabs.push({ id: 'meta', label: 'Meta' });
    tabs.push({ id: 'eval', label: 'Evaluate' });
    return tabs;
  }

  /** The tabs read a page at a time, each with the header field that counts its rows. */
  var PAGED_TABS = {
    items: { total: 'itemCount' },
    entries: { total: 'entryCount' },
    bytes: { total: 'byteSize' },
  };

  /**
   * Total rows behind a paged tab, so the toolbar can say "N of M".
   *
   * Bytes counts `byteSize`, not `itemCount`. The two are the same number for a
   * ByteArray or a single-byte String, but a wide CharacterCollection stores
   * each character in two or four bytes, so `DoubleByteString size` is half the
   * bytes the tab can read and `QuadByteString size` a quarter of them. Taking
   * the character count as the total made Load more / Load all vanish at the
   * character count, leaving the rest of the object unreachable.
   */
  function totalFor(col, tab) {
    var paged = PAGED_TABS[tab];
    return col.header && paged ? col.header[paged.total] : 0;
  }

  /**
   * The paging buttons a partially-loaded tab offers. "Load more" takes the
   * next page; "Load all" keeps going until the tab is complete — bounded by
   * the panel, which reads in pages and stops at a ceiling rather than holding
   * the session for a collection of a million elements.
   *
   * The ceiling is in the button's own tooltip, because a "Load all" that
   * quietly stops short of "all" is the kind of thing a user reads as a bug.
   * When a click actually stops there, {@link ceilingNote} says so.
   *
   * Both read the ceiling state of the tab named, not of the column: a column's
   * Items and Bytes tabs page at different sizes and stop at different totals,
   * and each keeps whatever its own last read reported.
   */
  function moreButtons(col, tab, remaining) {
    var cap = col.loadAllRows[tab] || 0;
    var title =
      cap > 0 && remaining > cap
        ? 'Load ' + cap + ' more of the remaining ' + remaining + ' (one click reads ' + cap + ')'
        : 'Load the remaining ' + remaining;
    return (
      '<button class="btn" data-more="page">Load more</button>' +
      '<button class="btn" data-more="all" title="' +
      esc(title) +
      '">Load all</button>'
    );
  }

  /** A Load more or Load all the session refused, with Try again to ask for it again. */
  function moreFailedNote(col, tab) {
    var failed = col.moreFailed[tab];
    if (!failed) return '';
    return (
      '<div class="load-note more-failed">' +
      failedHtml("Couldn't load more: " + failed.error, 'retryMore') +
      '</div>'
    );
  }

  /**
   * What the toolbar says when a "Load all" stopped at the ceiling rather than
   * at the end of the object: what happened, that another click continues, and
   * the setting that raises it. Without this the button reads as broken — it
   * says "all" and plainly didn't fetch all.
   */
  function ceilingNote(col, tab) {
    if (!col.stoppedAtLimit[tab]) return '';
    var cap = col.loadAllRows[tab] || 0;
    return (
      '<div class="load-note">Load all stopped at ' +
      cap +
      ' — click it again for the next ' +
      cap +
      '. Raise ' +
      settingLink(LOAD_ALL_SETTING) +
      ' to read more per click.</div>'
    );
  }

  /** The setting the ceiling note points at. */
  var LOAD_ALL_SETTING = 'gemstone.inspector.loadAllPageLimit';

  /**
   * A setting id as a link that opens it in Settings.
   *
   * Naming a setting and leaving the reader to find it is the note's weakest
   * part: it is advice you have to act on somewhere else, and `gemstone.` keys
   * are numerous enough that finding this one by hand is a search. A real
   * anchor, so it is reachable by Tab and activated by Enter the way a link is,
   * rather than a `<code>` with a click handler bolted on.
   */
  function settingLink(id) {
    return (
      '<a class="setting-link" href="#" data-setting="' +
      esc(id) +
      '" title="Open this setting in Settings"><code>' +
      esc(id) +
      '</code></a>'
    );
  }

  /**
   * How the Slots tab is ordered, for the whole panel rather than one column —
   * it is a reading preference, not a fact about an object, so it should not
   * have to be set again after every dive.
   *
   * Alphabetical by default: the stone answers `allInstVarNames`, which is
   * superclass-first then definition order, and on a class of any size that is
   * an order you cannot search by eye. Definition order stays one click away
   * because it is the order the class is written in, which is the one that
   * matters when you are reading the class rather than a value. Nothing is lost
   * by sorting: each row carries the `instVarAt:` index it was read at, so
   * writes are unaffected and definition order is just that index ascending.
   *
   * Dynamic instance variables come after the declared ones in either order, as
   * a group of their own: one may share its name with a declared slot. They
   * have no index, so their definition order is the order the stone answered
   * them in, the order they were added, kept in `arrived` before the first sort.
   */
  var slotSort = 'name';

  function sortSlots(rows) {
    rows.forEach(function (r, i) {
      if (r.arrived === undefined) r.arrived = i;
    });
    return rows.sort(function (a, b) {
      if (!!a.dynamic !== !!b.dynamic) return a.dynamic ? 1 : -1;
      if (slotSort === 'name') return String(a.label).localeCompare(String(b.label));
      return a.dynamic ? a.arrived - b.arrived : a.index - b.index;
    });
  }

  /**
   * The user may change the object in this column. A header from an older
   * panel, or none at all, says nothing either way and is taken as writable; the
   * stone still refuses a write it won't allow.
   */
  function canChange(col) {
    return !!col.header && col.header.writable !== false;
  }

  /** The tab offers Add: Items on a collection, Entries on a dictionary. */
  function canAddOn(col, tab) {
    if (!canChange(col)) return false;
    var kind = col.header.addKind;
    return (tab === 'items' && kind === 'element') || (tab === 'entries' && kind === 'entry');
  }

  /** The write-kind for rows on a tab; null when the tab isn't editable. */
  function slotKindFor(tab) {
    if (tab === 'slots') return 'instvar';
    if (tab === 'items') return 'indexed';
    if (tab === 'entries') return 'entry';
    return null;
  }

  /** The write-kind for one row: a dynamic instance variable goes by its name. */
  function rowKindFor(tab, row) {
    return row.dynamic ? 'dynamic' : slotKindFor(tab);
  }

  /** A row can be written: by its key, by name, or at the slot number it was read at. */
  function writableRow(kind, row) {
    if (kind === 'entry') return !!row.keyOop;
    return kind === 'dynamic' || !!row.index;
  }

  /** A dynamic instance variable's name, which it is written and removed by; undefined on other rows. */
  function dynamicName(row) {
    return row.dynamic ? row.label : undefined;
  }

  /**
   * A column's changes of a row (an edit or a revert) not yet shown, by request id. Until the view
   * has read the row again it still shows the element the change replaces, so a second change sent
   * now would name the wrong element: the row refuses another change until then.
   */
  function changesOf(col) {
    if (!col.changingRows) col.changingRows = Object.create(null);
    return col.changingRows;
  }

  var ROW_BUSY = 'This row is still being changed. Change it again once the Inspector has updated.';

  /** Which row a change is of, as kind, index, key or name, so a removal finds it too. */
  function changeKey(col, kind, r) {
    return col.oop + ' ' + kind + ' ' + (r.keyOop || r.name || r.index);
  }

  function noteRowChanging(col, kind, r, requestId) {
    changesOf(col)[requestId] = { key: changeKey(col, kind, r), landed: false };
  }

  /** Whether the row is still changing, saying so when it is. */
  function refuseIfChanging(col, kind, r) {
    var key = changeKey(col, kind, r);
    var changes = changesOf(col);
    for (var id in changes) {
      if (changes[id].key === key) {
        showEvent(ROW_BUSY, true);
        return true;
      }
    }
    return false;
  }

  /** A change's answer: refused, it changed nothing; landed, it waits for the rows read again. */
  function settleRowChange(col, msg) {
    var changes = changesOf(col);
    var change = changes[msg.requestId];
    if (!change) return;
    if (msg.ok && col.oop === msg.oop) change.landed = true;
    else delete changes[msg.requestId];
  }

  /** The column's rows were read again: its landed changes now show. */
  function rowsReadAgain(col) {
    var changes = changesOf(col);
    for (var id in changes) {
      if (changes[id].landed) delete changes[id];
    }
  }

  // ── Column DOM ────────────────────────────

  function createColumnDom(col) {
    var root = document.createElement('div');
    root.className = 'column';
    root.dataset.colId = col.id;
    root.innerHTML =
      '<div class="col-inner">' +
      '<div class="header">' +
      '<button class="nav-btn nav-back" title="Back to the previously inspected object">' +
      JasperSymbols.back +
      '</button>' +
      '<button class="nav-btn nav-fwd" title="Forward">&#8250;</button>' +
      '<span class="obj-class"></span>' +
      '<span class="obj-sep" style="display:none">&#8250;</span>' +
      '<span class="obj-label"></span>' +
      '<span class="header-oop"></span>' +
      bookmarks.markup +
      '<span class="col-close" title="Close">' +
      JasperSymbols.close +
      '</span>' +
      '</div>' +
      '<div class="tab-bar"></div>' +
      '<div class="content-pane"><div class="placeholder">Loading&#8230;</div></div>' +
      '</div>' +
      '<div class="col-resize-edge"></div>';
    col.el = {
      root: root,
      navBack: root.querySelector('.nav-back'),
      navFwd: root.querySelector('.nav-fwd'),
      objClass: root.querySelector('.obj-class'),
      objSep: root.querySelector('.obj-sep'),
      objLabel: root.querySelector('.obj-label'),
      headerOop: root.querySelector('.header-oop'),
      bookmark: root.querySelector('.col-bookmark'),
      tabBar: root.querySelector('.tab-bar'),
      contentPane: root.querySelector('.content-pane'),
    };
    return root;
  }

  /**
   * Point a column at an object, and place that object in the column's history.
   *
   * The history is the list of objects this column has shown, with
   * `historyIndex` marking the one on screen. A dive truncates anything ahead of
   * the cursor and appends — the same "new branch discards the forward stack"
   * rule a browser's history follows. A Back or Forward step arrives with
   * `msg.remember` false because `navigate` has already moved the cursor; only
   * the very first load of a fresh column seeds the list.
   */
  function populateColumn(col, msg) {
    if (msg.remember) {
      col.history = col.history.slice(0, col.historyIndex + 1);
      col.history.push({ oop: msg.oop, label: msg.label || '' });
      col.historyIndex = col.history.length - 1;
    } else if (col.history.length === 0) {
      col.history = [{ oop: msg.oop, label: msg.label || '' }];
      col.historyIndex = 0;
    }
    col.oop = msg.oop;
    col.header = msg.header || null;
    col.label = msg.label || '';
    col.className = col.header ? col.header.className : '';
    // The editor tab is named for the OBJECT — its class, with a count for a
    // String or ByteArray (titleFor). The label is whatever opened this column,
    // and after an Inspect It in a workspace that is the whole expression you
    // selected, which makes for a tab you cannot read and cannot tell apart from
    // the next one. It still has a home: the column header, where "what
    // produced this" is the useful thing to know.
    col.title = titleFor(col);
    col.activeTab = null;
    // Prototype-less: tabData, loadedRows, stoppedAtLimit and loadAllRows are
    // all keyed by the tab name the host sends, and methodSource by a selector,
    // so a plain object would let `__proto__` through to Object.prototype. See
    // makeState below.
    col.tabData = Object.create(null);
    col.loadedRows = Object.create(null);
    col.quietLoad = null;
    col.evalText = '';
    col.evalOut = null;
    col.metaSubTab = 'instanceMethods';
    col.metaRenderedSubTab = null;
    col.openSelector = null;
    col.methodSource = Object.create(null);
    col.methodSourceFailed = null;
    col.bytesRadix = 16;
    col.chordArmed = false;
    col.evalVarsRequested = false;
    col.editing = null;
    col.editError = null;
    col.adding = null;
    col.filters = Object.create(null);
    col.anchorRow = null;
    col.stoppedAtLimit = Object.create(null);
    col.loadAllRows = Object.create(null);
    col.morePending = Object.create(null);
    col.moreFailed = Object.create(null);
    col.restoreScrollTop = 0;
    col.restoreSelectedRow = null;

    var e = col.el;
    e.objClass.textContent = col.className;
    e.objSep.style.display = col.label ? '' : 'none';
    e.objLabel.textContent = col.label;
    e.objLabel.title = col.header ? col.header.printString : '';
    e.headerOop.textContent = 'oop ' + col.oop;
    bookmarks.render(col);
    renderNav(col);

    if (msg.failed !== undefined) {
      e.tabBar.innerHTML = '';
      e.contentPane.innerHTML =
        '<div class="placeholder tab-failed">' +
        failedHtml("Couldn't read this object: " + msg.failed, 'retryColumn') +
        '</div>';
      return;
    }
    var tabs = tabsFor(col.header);
    e.tabBar.innerHTML = tabs
      .map(function (t) {
        return '<div class="tab" data-tab="' + t.id + '">' + esc(t.label) + '</div>';
      })
      .join('');
    activateTab(col, tabs[0].id);
  }

  /**
   * What the editor tab is called while this column has focus.
   *
   * Jadeite's own inspector caption is `'Jadeite Inspector on ', <class name>`,
   * plus `(N characters)` for a String and `(N bytes)` for a ByteArray — the
   * class, not the printString. That is the better answer for an editor tab:
   * a printString is as long as the object feels like being, is often nearly
   * identical between two objects of the same class, and after an Inspect It in
   * a workspace it is the least recognisable thing on the tab strip. The class
   * name is short, stable, and the thing you are actually looking for when
   * picking one of six open inspectors out of the strip.
   *
   * The size suffix follows Jadeite exactly, for the two classes where the size
   * is the fact you want without opening anything.
   */
  function titleFor(col) {
    var name = col.className || '';
    if (!col.header || !col.header.sizeUnit) return name;
    return name + ' (' + col.header.itemCount + ' ' + col.header.sizeUnit + ')';
  }

  function renderNav(col) {
    col.el.navBack.disabled = col.historyIndex <= 0;
    col.el.navFwd.disabled = col.historyIndex >= col.history.length - 1;
  }

  /**
   * Step the column's history cursor and ask the host for whatever object lands
   * under it. `remember: false` on the way out, so the reply doesn't push the
   * object we just moved to back onto the list.
   */
  function navigate(col, delta) {
    var target = col.historyIndex + delta;
    if (target < 0 || target >= col.history.length) return;
    col.historyIndex = target;
    var entry = col.history[target];
    post({
      command: 'diveHere',
      columnId: col.id,
      oop: entry.oop,
      label: entry.label,
      remember: false,
    });
  }

  /** Show `oop` in this column, in place, recording it in the column's history. */
  function dive(col, oop, label) {
    post({ command: 'diveHere', columnId: col.id, oop: oop, label: label, remember: true });
  }

  // ── Tabs ──────────────────────────────────

  /**
   * Show a tab, fetching its first page if this column hasn't read it yet.
   *
   * `through` asks the host to keep reading pages until at least that many rows
   * are in hand — how a refetch restores a tab the user had already paged past
   * the first page. Omitted for a plain tab switch, which takes one page.
   */
  function activateTab(col, tab, through) {
    col.activeTab = tab;
    var tabEls = col.el.tabBar.querySelectorAll('.tab');
    for (var i = 0; i < tabEls.length; i++) {
      tabEls[i].classList.toggle('active', tabEls[i].dataset.tab === tab);
    }
    if (tab === 'eval') {
      renderEval(col);
      showSelection();
      return;
    }
    if (col.tabData[tab] !== undefined) {
      renderTab(col);
      return;
    }
    col.el.contentPane.innerHTML = '<div class="placeholder">Loading&#8230;</div>';
    showSelection();
    // A print holds the session until it answers, so a second request would
    // only be refused as busy; the first one's reply fills the tab.
    if (tab === 'print') {
      if (col.printPendingOop === col.oop) return;
      col.printPendingOop = col.oop;
    }
    post({
      command: 'fetchTab',
      columnId: col.id,
      oop: col.oop,
      tab: tab,
      from: 1,
      through: through || 0,
    });
  }

  function renderTab(col) {
    var tab = col.activeTab;
    var pane = col.el.contentPane;
    var data = col.tabData[tab];
    if (data === undefined || data === null) {
      pane.innerHTML = '<div class="placeholder">Nothing to show.</div>';
    } else if (tab === 'print') renderPrint(col, pane, data);
    else if (tab === 'meta') renderMeta(col, pane, data);
    else if (tab === 'bytes') renderBytes(col, pane, data);
    else renderRows(col, pane, data);
    showSelection();
  }

  /** The Print tab, with a note when the host's fetch stopped at its cap. */
  function renderPrint(col, pane, text) {
    pane.innerHTML = '';
    var div = document.createElement('div');
    div.className = 'detail-value';
    div.textContent = text;
    pane.appendChild(div);
    if (!col.printCutShortAt) return;
    var note = document.createElement('div');
    note.className = 'load-note';
    note.textContent =
      'Cut short at about ' + col.printCutShortAt.toLocaleString('en-US') + ' characters.';
    pane.appendChild(note);
  }

  /**
   * A tab whose first read failed. Its data stays unset, so Try again, or a
   * click on the tab, fetches it afresh.
   */
  function renderTabFailed(col, error) {
    col.el.contentPane.innerHTML =
      '<div class="placeholder tab-failed">' +
      failedHtml("Couldn't load this tab: " + error, 'retryTab') +
      '</div>';
  }

  /** Why a read failed, and a Try again button with `action` for its data-action. */
  function failedHtml(reason, action) {
    return (
      '<span class="tab-failed-reason">' +
      esc(reason) +
      '</span><button class="btn" data-action="' +
      action +
      '">Try again</button>'
    );
  }

  // ── Row tables (Slots / Items / Entries) ──

  function renderRows(col, pane, rows) {
    var tab = col.activeTab;
    var labelHead = tab === 'entries' ? 'Key' : tab === 'items' ? 'Index' : 'Name';
    var total = totalFor(col, tab);
    var html = '';

    // Sorting in place keeps `data-row` pointing at the same row the user sees;
    // every action on a row goes through this array.
    if (tab === 'slots') sortSlots(rows);
    var partial = total > rows.length;
    var addable = canAddOn(col, tab);
    var filter = col.filters[tab];
    var shown = filter
      ? rows.filter(function (r) {
          return matchesFilter(filter, r);
        })
      : rows;
    if (!canChange(col)) {
      html +=
        '<div class="load-note read-only-note">You can\'t change this object: it is ' +
        "invariant, or your object security policy doesn't let you write it.</div>";
    }
    if (partial || addable || rows.length > 0) {
      html +=
        '<div class="toolbar">' +
        '<button class="btn" data-filter="1" title="Show only the loaded rows that match">' +
        'Filter&#8230;</button>' +
        (addable
          ? '<button class="btn" data-add="1" title="Add ' +
            (tab === 'entries' ? 'a key and its value' : 'an element') +
            '">Add&#8230;</button>'
          : '') +
        (partial
          ? '<span class="toolbar-label">Showing ' +
            rows.length +
            ' of ' +
            total +
            '</span>' +
            moreButtons(col, tab, total - rows.length)
          : '') +
        '</div>' +
        ceilingNote(col, tab) +
        moreFailedNote(col, tab);
    }
    if (filter) html += filterNote(filter, shown.length, rows.length, partial);
    html += '<div class="table-wrap"><table class="rows"><thead><tr>';
    // On Slots the Name header is the sort control, the way a table's header
    // usually is — no separate row of buttons above the table to spend space on.
    html +=
      '<th class="cell-label' +
      (tab === 'slots'
        ? ' sortable" data-slot-sort="1" title="Sort by name, or by the order the classes declare them'
        : '') +
      '">' +
      labelHead +
      (tab === 'slots'
        ? '<span class="sort-mark">' +
          (slotSort === 'name' ? JasperSymbols.sortAscending : JasperSymbols.declaredOrder) +
          '</span>'
        : '') +
      '</th><th>Value</th><th class="cell-class">Class</th></tr></thead><tbody>';

    var headed = false;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (filter && !matchesFilter(filter, r)) continue;
      if (r.dynamic && !headed) {
        headed = true;
        html +=
          '<tr class="dynamic-heading" title="Added to this one object with ' +
          'dynamicInstVarAt:put:, not declared by its class">' +
          '<td colspan="3">Dynamic instance variables</td></tr>';
      }
      html +=
        '<tr data-row="' +
        i +
        '"' +
        (r.dynamic ? ' class="dynamic-row"' : '') +
        '>' +
        '<td class="cell-label" title="' +
        esc(r.label) +
        '">' +
        (filter ? showMatch(r.label, filter) : esc(r.label)) +
        '</td>' +
        '<td class="cell-value' +
        (r.revertible || r.revertsAdd ? ' cell-edited' : '') +
        '" title="' +
        esc(r.value) +
        '">' +
        (r.revertible || r.revertsAdd
          ? '<button class="revert-btn" data-revert="' +
            i +
            '" title="' +
            (r.revertible
              ? 'Restore the original value'
              : tab === 'entries'
                ? 'Remove the key you added'
                : 'Remove the element you added') +
            '">' +
            JasperSymbols.revert +
            '</button> '
          : '') +
        (filter ? showMatch(r.value, filter) : esc(r.value)) +
        '</td>' +
        '<td class="cell-class">' +
        esc(r.className) +
        '</td>' +
        '</tr>';
    }
    if (partial) {
      html +=
        '<tr class="load-more-row" data-more="page"><td colspan="3">Load ' +
        Math.min(PAGE_SIZE, total - rows.length) +
        ' more&#8230;</td></tr>';
    }
    if (rows.length === 0 && !col.adding) {
      html += '<tr class="empty-row"><td colspan="3">Empty.</td></tr>';
    } else if (shown.length === 0 && !col.adding) {
      html += '<tr class="empty-row"><td colspan="3">No loaded rows match.</td></tr>';
    }
    if (col.adding && addable) html += addEditorRow(tab);
    html += '</tbody></table></div>';
    if (col.editError) html += '<div class="edit-error">' + esc(col.editError) + '</div>';
    pane.innerHTML = html;
    if (col.adding && addable) wireAddEditor(col, pane);
    restoreRowView(col, pane);
  }

  /** Whether a row's label or its value, as shown, matches the filter. */
  function matchesFilter(filter, row) {
    return filter.match.test(row.label) || filter.match.test(row.value);
  }

  /** Characters kept before a match, so a match far into a value shows with a little context. */
  var MATCH_LEAD = 20;

  /**
   * A row's text with the filter's match in bold. A match far into the text
   * shows from just before it, behind an ellipsis: the column cuts a long value
   * off at its right edge, and the match would otherwise be cut off with it,
   * leaving every filtered row looking alike.
   */
  function showMatch(text, filter) {
    var m = filter.match.exec(text);
    if (!m || m[0].length === 0) return esc(text);
    var start = m.index > MATCH_LEAD ? m.index - MATCH_LEAD : 0;
    return (
      (start > 0 ? '&#8230;' : '') +
      esc(text.slice(start, m.index)) +
      '<b>' +
      esc(m[0]) +
      '</b>' +
      esc(text.slice(m.index + m[0].length))
    );
  }

  /**
   * The line under the toolbar while a filter is on. It searches only the rows
   * already loaded, so on a partly loaded tab it says so: a row that isn't
   * listed may just not be loaded yet.
   */
  function filterNote(filter, matched, loaded, partial) {
    return (
      '<div class="load-note filter-note">Filter: <code>' +
      esc(filter.filter) +
      '</code> &#8212; ' +
      matched +
      ' of ' +
      loaded +
      ' loaded rows match.' +
      (partial ? ' Load more to search further.' : '') +
      ' <button class="revert-btn" data-clear-filter="1" title="Clear the filter">' +
      JasperSymbols.close +
      '</button></div>'
    );
  }

  /**
   * Take a re-read header: the print in the label's hover, the count in the
   * title, the tab bar. Answers whether the tab on screen is still one of the
   * column's tabs.
   */
  function applyHeader(col, header) {
    col.header = header;
    col.title = titleFor(col);
    col.el.objLabel.title = header.printString;
    var tabs = tabsFor(header);
    col.el.tabBar.innerHTML = tabs
      .map(function (t) {
        return (
          '<div class="tab' +
          (t.id === col.activeTab ? ' active' : '') +
          '" data-tab="' +
          t.id +
          '">' +
          esc(t.label) +
          '</div>'
        );
      })
      .join('');
    Columns.focus(col, true);
    return tabs.some(function (t) {
      return t.id === col.activeTab;
    });
  }

  // ── Adding ────────────────────────────────

  /**
   * The editor for a new element, or for a new key and its value: a row at
   * the foot of the table. Both are expressions the stone evaluates with the
   * collection as `self`, so the value is a textarea — Shift+Enter starts a new
   * line, and a statement list with temporaries is as welcome as a literal.
   */
  function addEditorRow(tab) {
    return (
      '<tr class="add-row"><td colspan="3">' +
      (tab === 'entries'
        ? '<input class="row-editor add-key" type="text" placeholder="Key expression">'
        : '') +
      '<textarea class="row-editor add-value" rows="2" spellcheck="false" placeholder="' +
      (tab === 'entries' ? 'Value expression' : 'Expression to add') +
      '"></textarea>' +
      '<div class="eval-hint">Enter adds &#183; Shift+Enter starts a new line &#183; ' +
      'Escape cancels &#183; <code>self</code> is the collection</div>' +
      '</td></tr>'
    );
  }

  function wireAddEditor(col, pane) {
    var key = pane.querySelector('.add-key');
    var value = pane.querySelector('.add-value');
    var adding = col.adding;
    if (key) key.value = adding.key;
    value.value = adding.value;
    [key, value].forEach(function (box) {
      if (!box) return;
      box.addEventListener('input', function () {
        adding.key = key ? key.value : '';
        adding.value = value.value;
      });
      box.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' && !ev.shiftKey) {
          ev.preventDefault();
          ev.stopPropagation();
          adding.key = key ? key.value : '';
          adding.value = value.value;
          commitAdd(col);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          ev.stopPropagation();
          col.adding = null;
          col.editError = null;
          renderTab(col);
        }
      });
    });
    (key && !adding.key ? key : value).focus();
  }

  function beginAdd(col) {
    if (!col.adding) col.adding = { key: '', value: '' };
    col.editError = null;
    renderTab(col);
  }

  /**
   * Send the typed expressions. The editor stays open, text and all, until the
   * stone answers, and a second Enter meanwhile is ignored: the add may be
   * waiting its turn, and sending it again would add it twice.
   */
  function commitAdd(col) {
    var adding = col.adding;
    if (!adding || adding.pending || !adding.value.trim()) return;
    if (col.activeTab === 'entries' && !adding.key.trim()) return;
    adding.pending = true;
    col.editError = null;
    if (col.activeTab === 'entries') {
      postWrite('Added key ' + briefly(adding.key.trim()), "Couldn't add", {
        command: 'addEntry',
        columnId: col.id,
        oop: col.oop,
        keyExpression: adding.key,
        valueExpression: adding.value,
      });
    } else {
      postWrite('Added ' + briefly(adding.value.trim()), "Couldn't add", {
        command: 'addElement',
        columnId: col.id,
        oop: col.oop,
        expression: adding.value,
      });
    }
  }

  /**
   * A change to the object landed — an edit, a revert, an add, a removal. Its
   * print is new, and after an add or a removal so are its count and maybe its
   * tab set, so the header the host re-read replaces the old one. Every tab's
   * contents are stale, the Print tab's included; the one on screen is read
   * again to the length it had.
   */
  function applyChange(col, header) {
    col.adding = null;
    col.editError = null;
    if (header && !applyHeader(col, header)) {
      col.tabData = Object.create(null);
      col.quietLoad = tabsFor(header)[0].id;
      activateTab(col, col.quietLoad);
      return;
    }
    col.quietLoad = col.activeTab;
    for (var tab in col.tabData) {
      if (tab !== col.activeTab) delete col.tabData[tab];
    }
    refetchActiveTab(col);
  }

  /**
   * Note where the reader is, before a write's answer rebuilds the table:
   * re-read on success, redrawn with the error on failure. {@link restoreRowView}
   * puts these back. A null row keeps the scroll position and selects nothing.
   */
  function rememberRowView(col, rowIndex) {
    var scroller = col.el.contentPane.querySelector('.table-wrap');
    col.restoreScrollTop = scroller ? scroller.scrollTop : 0;
    col.restoreSelectedRow = rowIndex;
  }

  /**
   * Put the reader back where they were after a write redrew the table.
   *
   * A successful edit or revert re-reads the tab, because every printString and
   * OOP on it is stale — and a rebuilt table starts at offset zero with nothing
   * selected. On a row past the first screenful that means the row you just
   * edited, the whole reason you were looking, scrolls out of sight, and Enter
   * has nothing to act on. Both are put back: the offset the table was at, and
   * the row the edit was on.
   *
   * Set only around a write and cleared here, so an ordinary tab
   * switch still starts at the top, where it should.
   */
  function restoreRowView(col, pane) {
    if (col.restoreScrollTop) {
      var scroller = pane.querySelector('.table-wrap');
      if (scroller) scroller.scrollTop = col.restoreScrollTop;
      col.restoreScrollTop = 0;
    }
    if (col.restoreSelectedRow === null || col.restoreSelectedRow === undefined) return;
    var tr = pane.querySelector('tr[data-row="' + col.restoreSelectedRow + '"]');
    if (tr) tr.classList.add('selected');
    col.restoreSelectedRow = null;
  }

  /**
   * Open the inline editor on a row. The typed expression is evaluated with the
   * inspected object as `self`, so `self class` and the object's own instance
   * variables are all in scope.
   */
  function beginEdit(col, rowIndex) {
    var rows = col.tabData[col.activeTab];
    if (!rows || !rows[rowIndex]) return;
    var row = rows[rowIndex];
    var kind = rowKindFor(col.activeTab, row);
    if (!kind || !writableRow(kind, row)) return;
    if (
      refuseIfChanging(col, kind, { index: row.index, keyOop: row.keyOop, name: dynamicName(row) })
    )
      return;

    var cell = col.el.contentPane.querySelector('tr[data-row="' + rowIndex + '"] .cell-value');
    if (!cell) return;
    col.editing = {
      rowIndex: rowIndex,
      kind: kind,
      index: row.index,
      keyOop: row.keyOop,
      name: dynamicName(row),
      valueOop: row.oop,
    };
    cell.innerHTML = '<input class="row-editor" type="text">';
    var input = cell.querySelector('.row-editor');
    input.value = row.value;
    input.select();
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        // Stop here. `commitEdit` clears `col.editing`, so by the time this
        // Enter reached the strip's own handler that guard would be down and
        // the keystroke would be read as "dive into the selected row" — editing
        // a Character of a String would commit the write and then replace the
        // column with an inspector on the Character.
        ev.preventDefault();
        ev.stopPropagation();
        commitEdit(col, input.value);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        cancelEdit(col);
      }
    });
    input.addEventListener('blur', function () {
      if (col.editing) cancelEdit(col);
    });
  }

  function commitEdit(col, expression) {
    var edit = col.editing;
    if (!edit) return;
    col.editing = null;
    col.editError = null;
    rememberRowView(col, edit.rowIndex);
    var label = rowLabel(col, edit.rowIndex);
    var requestId = postWrite('Changed ' + label, "Couldn't change " + label, {
      command: 'setSlot',
      columnId: col.id,
      oop: col.oop,
      kind: edit.kind,
      index: edit.index,
      keyOop: edit.keyOop,
      name: edit.name,
      valueOop: edit.valueOop,
      expression: expression,
    });
    noteRowChanging(col, edit.kind, edit, requestId);
  }

  function cancelEdit(col) {
    col.editing = null;
    renderTab(col);
  }

  /**
   * A write landed: every printString and OOP on the tab is stale, so refetch.
   *
   * Refetched to the extent the user had already loaded, not back to page one.
   * Editing a row at index 150 of a 500-element Array — reachable only by
   * having clicked Load more or Load all — must not answer by redrawing rows
   * 1-100, which would take the row just written off the screen.
   */
  function refetchActiveTab(col) {
    var loaded = col.loadedRows[col.activeTab] || 0;
    col.tabData[col.activeTab] = undefined;
    col.loadedRows[col.activeTab] = 0;
    activateTab(col, col.activeTab, loaded);
  }

  // ── Bytes ─────────────────────────────────

  /**
   * A byte dump of the object's raw storage: the 1-based index of the first
   * byte on each line, sixteen byte values, then those bytes read as text with
   * anything unprintable shown as a dot.
   *
   * The index column is what ties a line back to the object: the byte under
   * column `n` of the line labelled `i` is `obj _basicAt: i + n`, which is the
   * read the panel made to get it. It is printed in plain decimal against a
   * column header, because a zero-padded number beside a field of hex reads as
   * a hex offset, and then the whole line is a puzzle.
   *
   * Hex is the default because two fixed characters per byte is what makes the
   * columns line up under the header; `Dec` shows the same values as the
   * integers they are. The choice is per column and costs no round trip — the
   * bytes are already here, only their formatting changes.
   *
   * Hex is zero-padded, decimal space-padded, and the column headers follow
   * whichever is showing. `00` is what a zero byte looks like in every hex dump
   * there has ever been; space-padded, a NUL came out as ` 0`, which reads as a
   * one-digit number that has drifted off its column — and on a wide String,
   * where every other byte is a NUL, that turned the whole line into
   * `61  0 61  0` instead of the `61 00 61 00` that shows the pairing at a
   * glance. Decimal keeps its spaces: `097` is not a number anyone writes.
   */
  function renderBytes(col, pane, bytes) {
    var radix = col.bytesRadix === 10 ? 10 : 16;
    var width = radix === 16 ? 2 : 3;
    var fill = radix === 16 ? '0' : ' ';
    var total = totalFor(col, 'bytes');
    var head = padStart('Index', INDEX_WIDTH) + ' ';
    for (var c = 0; c < BYTES_PER_LINE; c++) {
      head += ' ' + padStart(c.toString(radix), width, fill);
    }
    head += '  Text';

    var lines = [];
    for (var i = 0; i < bytes.length; i += BYTES_PER_LINE) {
      var values = '';
      var text = '';
      for (var j = 0; j < BYTES_PER_LINE; j++) {
        if (i + j < bytes.length) {
          var b = bytes[i + j];
          values += ' ' + padStart(b.toString(radix), width, fill);
          text += b >= 32 && b < 127 ? String.fromCharCode(b) : '.';
        } else {
          values += padStart('', width + 1);
        }
      }
      lines.push(
        '<span class="off">' +
          padStart(String(i + 1), INDEX_WIDTH) +
          '</span> ' +
          values +
          '  <span class="txt">' +
          esc(text) +
          '</span>',
      );
    }

    pane.innerHTML =
      '<div class="toolbar">' +
      '<span class="toolbar-label">Showing ' +
      bytes.length +
      ' of ' +
      total +
      ' bytes</span>' +
      (total > bytes.length ? moreButtons(col, 'bytes', total - bytes.length) : '') +
      '<span class="toolbar-gap"></span>' +
      '<button class="btn' +
      (radix === 16 ? ' active' : '') +
      '" data-radix="16" title="Show each byte in hexadecimal">Hex</button>' +
      '<button class="btn' +
      (radix === 10 ? ' active' : '') +
      '" data-radix="10" title="Show each byte as the integer it is">Dec</button>' +
      '</div>' +
      ceilingNote(col, 'bytes') +
      moreFailedNote(col, 'bytes') +
      '<div class="bytes">' +
      (lines.length
        ? '<div class="bytes-head">' + head + '</div>' + lines.join('<br>')
        : 'No bytes.') +
      '</div>';
  }

  /** Bytes shown per dump line, and the width the index column is aligned to. */
  var BYTES_PER_LINE = 16;
  var INDEX_WIDTH = 7;

  function padStart(s, width, fill) {
    s = String(s);
    while (s.length < width) s = (fill || ' ') + s;
    return s;
  }

  // ── Meta ──────────────────────────────────

  /**
   * The Meta tab, laid out as the Enhanced Inspector lays its own out, so the
   * two do not present the same facts in two different shapes: the class name,
   * an info bar carrying superclass, class category and OOP, and then a sub-tab bar
   * over the one thing you asked to see.
   *
   * Definition and Comment are sub-tabs there rather than sections stacked
   * above the selectors, which is what this used to be — and stacking them cost
   * the selector list its screen: a class with a real comment pushed every
   * method below the fold. The class category is the "Class Category" field of
   * the info bar, not a section, for the same reason. It is `cls category` — the
   * thing the Explorer's Class Categories pane lists — and NOT a Rowan package,
   * which is what calling it "Package" claimed.
   *
   * A selector row opens its source on a click and offers Browse Method on a
   * right-click (see showMethodCtxMenu); the browse lands in the GemStone
   * Explorer, where the debugger's Browse and this panel's Browse Class go.
   */
  function renderMeta(col, pane, meta) {
    if (!meta) {
      pane.innerHTML = '<div class="placeholder">Class metadata unavailable.</div>';
      return;
    }
    var html =
      '<div class="meta">' +
      '<div class="meta-head">' +
      '<div class="meta-head-label">Class</div>' +
      '<div class="meta-class-name">' +
      esc(meta.className) +
      '</div>' +
      '</div>' +
      '<div class="meta-info-bar">' +
      metaFact('Superclass', meta.superclassName) +
      metaFact('Class Category', meta.category) +
      metaFact('OOP', col.oop) +
      '</div>' +
      '<div class="meta-sub-bar">';
    var subTabs = metaSubTabs(meta);
    for (var t = 0; t < subTabs.length; t++) {
      html +=
        '<div class="tab' +
        (col.metaSubTab === subTabs[t].id ? ' active' : '') +
        '" data-metatab="' +
        subTabs[t].id +
        '">' +
        esc(subTabs[t].label) +
        '</div>';
    }
    html += '</div><div class="meta-sub-content">' + renderMetaSubTab(col, meta) + '</div></div>';
    withMetaScrollKept(col, pane, html);
  }

  /** One `Label: value` cell of the info bar; an em dash when the stone had none. */
  function metaFact(label, value) {
    return '<span>' + esc(label) + ': <strong>' + esc(value || '\u2014') + '</strong></span>';
  }

  /**
   * The sub-tabs, in the Enhanced Inspector's order. The two method lists carry
   * their counts, because the number of selectors is the thing you most often
   * want from this tab without opening it.
   */
  function metaSubTabs(meta) {
    return [
      {
        id: 'instanceMethods',
        label: 'Instance Methods (' + meta.instanceSelectors.length + ')',
      },
      { id: 'classMethods', label: 'Class Methods (' + meta.classSelectors.length + ')' },
      { id: 'definition', label: 'Definition' },
      { id: 'comment', label: 'Comment' },
    ];
  }

  function renderMetaSubTab(col, meta) {
    if (col.metaSubTab === 'definition') {
      return '<pre class="meta-pre">' + esc(meta.definition || '') + '</pre>';
    }
    if (col.metaSubTab === 'comment') {
      return meta.comment
        ? '<pre class="meta-pre meta-comment">' + esc(meta.comment) + '</pre>'
        : '<div class="placeholder">No comment.</div>';
    }
    var isClassSide = col.metaSubTab === 'classMethods';
    var selectors = isClassSide ? meta.classSelectors : meta.instanceSelectors;
    if (!selectors.length) return '<div class="placeholder">No methods.</div>';
    var html = '<div class="method-list">';
    for (var i = 0; i < selectors.length; i++) {
      var sel = selectors[i];
      var open = col.openSelector === sel;
      html +=
        '<div class="method-item' +
        (open ? ' open' : '') +
        '" data-selector="' +
        esc(sel) +
        '">' +
        esc(sel) +
        '</div>';
      if (open) {
        html += '<div class="method-source-box">' + methodSourceHtml(col, sel) + '</div>';
      }
    }
    return html + '</div>';
  }

  function methodSourceHtml(col, selector) {
    var key = metaSourceKey(col, selector);
    if (col.methodSource[key] !== undefined) return esc(col.methodSource[key]);
    var failed = col.methodSourceFailed;
    if (failed && failed.key === key) {
      return failedHtml("Couldn't load the source: " + failed.error, 'retrySource');
    }
    return 'Loading…';
  }

  /** Which side a fetched source belongs to; a selector can exist on both. */
  function metaSourceKey(col, selector) {
    return (col.metaSubTab === 'classMethods' ? 'class' : 'instance') + ':' + selector;
  }

  /**
   * Redraw the Meta tab without throwing the reader back to the top.
   *
   * Opening a selector rebuilds the whole tab, and the rebuilt scroller starts
   * at offset zero — so the source you asked for appeared somewhere off screen
   * and the list you were reading was gone. The source box is inserted *below*
   * the selector clicked, so nothing above it moves and putting the old offset
   * back leaves the click where the user left it. Switching between Instance
   * and Class is a different list, and starts at the top as it should.
   */
  function withMetaScrollKept(col, pane, html) {
    // `.meta-sub-content` is the element that scrolls — `.meta` is the flex
    // column holding the fixed heading above it.
    var prev = pane.querySelector('.meta-sub-content');
    var keepTop = prev && col.metaRenderedSubTab === col.metaSubTab ? prev.scrollTop : 0;
    pane.innerHTML = html;
    col.metaRenderedSubTab = col.metaSubTab;
    var next = pane.querySelector('.meta-sub-content');
    if (next && keepTop) next.scrollTop = keepTop;
  }

  // ── Evaluate pane ─────────────────────────

  /**
   * The pane's keys, its chord and the expressions it has run are shared with the debugger's
   * evaluate pane — one module, loaded by both webviews, so a gesture cannot come to mean two things
   * depending on which panel you are in. See client/src/webview/evaluatePane.js; the modes
   * themselves are in client/src/evaluateMode.ts.
   *
   * ONE per column, created once and kept there. This tab is redrawn whenever an answer lands, so a
   * walk whose place lived in the drawing would be lost every time the stone replied; the pane looks
   * its box up through the column, which is what survives the redraw.
   *
   * What stays here is the three things this panel does its own way: the box lives in a column's
   * content pane, a message that is not a result borrows the chord-hint line, and an expression
   * reaches the host as `evaluate` against the inspected object.
   */
  function evalPaneFor(col) {
    if (col.evalPane) return col.evalPane;
    col.evalPane = EvaluatePane.create({
      input: function () {
        return col.el.contentPane.querySelector('.eval-input');
      },
      send: function (expr, mode) {
        post({
          command: 'evaluate',
          columnId: col.id,
          oop: col.oop,
          expression: expr,
          mode: mode,
        });
      },
      syncText: function (text) {
        col.evalText = text;
        showClearWhenTyped(col);
      },
      /**
       * The chord hint is the pane's status surface: the output area belongs to what the stone
       * returned, and a toast is far too loud for a keystroke. It is borrowed and handed back.
       */
      showStatus: function (text) {
        var hint = col.el.contentPane.querySelector('.eval-hint');
        if (!hint) return;
        hint.textContent = text;
        hint.classList.add('flash');
      },
      restStatus: function () {
        var hint = col.el.contentPane.querySelector('.eval-hint');
        if (!hint) return;
        hint.classList.remove('flash');
        setChordHint(col, chordLegend());
      },
      setChordArmed: function (armed) {
        // Mirrored on the column because setChordHint styles the line from it.
        col.chordArmed = armed;
        setChordHint(col, armed ? EvaluatePane.chordLabel() + '&#8230;' : chordLegend());
      },
      clearPane: function () {
        col.evalText = '';
        col.evalOut = null;
        renderEval(col);
        var input = col.el.contentPane.querySelector('.eval-input');
        if (input) input.focus();
      },
      // Escape on an already-empty box: the debugger's pane closes on it, but this one is a tab in a
      // column and has no closed state to reach, so there is nothing to do.
    });
    return col.evalPane;
  }

  /** What the chord-hint line says when nothing is half-typed. */
  function chordLegend() {
    return EvaluatePane.chordLabel() + ' D &#183; E &#183; I';
  }

  /**
   * The names the pane will type for you, grouped by the class that declares
   * them.
   *
   * Every declared one is in scope: `allInstVarNames` is the whole chain, so an
   * inherited instance variable is as writable here as one the class declares
   * itself — grouping under the declaring class is what makes that visible
   * rather than something you have to already know. The receiver comes first,
   * on its own, because `self` is the one name that is always there. Dynamic
   * instance variables come last, under Dynamic.
   *
   * Each row carries the class of the value currently in the slot, which is the
   * other half of what you need before sending it anything.
   */
  function evalVariableGroups(col) {
    var groups = [{ owner: 'Receiver', vars: [{ name: 'self', className: selfSummary(col) }] }];
    var rows = col.tabData.slots;
    if (!rows) return groups;
    // Declaration order, root class first, so the groups read down the chain
    // however the Slots tab itself happens to be sorted.
    var ordered = rows
      .filter(function (r) {
        return !r.dynamic;
      })
      .sort(function (a, b) {
        return a.index - b.index;
      });
    for (var i = 0; i < ordered.length; i++) {
      var owner = ordered[i].definingClass || col.className || '';
      var group = groups[groups.length - 1];
      if (group.owner !== owner) {
        group = { owner: owner, vars: [] };
        groups.push(group);
      }
      group.vars.push({ name: ordered[i].label, className: ordered[i].className });
    }
    // A dynamic variable isn't in scope by name, so its entry is the expression that reads it.
    // In the order they were added, whatever sortSlots has done to the shared rows in place:
    // until it first runs, `arrived` is unset and the rows are still in that order.
    var dynamic = rows
      .filter(function (r) {
        return r.dynamic;
      })
      .sort(function (a, b) {
        return (a.arrived || 0) - (b.arrived || 0);
      });
    if (dynamic.length) {
      groups.push({
        owner: 'Dynamic instance variables',
        vars: dynamic.map(function (r) {
          return { name: r.readExpression, className: r.className, isExpression: true };
        }),
      });
    }
    return groups;
  }

  /**
   * How the receiver is described beside `self`: its class, and how much of it
   * there is.
   *
   * An Array or a String has no named instance variables at all, so the list
   * would otherwise be one row saying `self` and nothing else. The size is the
   * fact that makes the pane useful for those objects — it is what tells you
   * that `self at: 12` is a question you can ask, and what the answer to
   * `self size` is going to be before you ask it.
   */
  function selfSummary(col) {
    var name = col.className || '';
    var h = col.header;
    if (!h) return name;
    if (h.sizeUnit) return name + ' (' + countOf(h.itemCount, h.sizeUnit) + ')';
    if (h.isDictionary && h.entryCount) return name + ' (' + countOf(h.entryCount, 'entries') + ')';
    if (h.itemCount) return name + ' (' + countOf(h.itemCount, 'items') + ')';
    return name;
  }

  /** `1 item` rather than `1 items`; the plural forms all just lose the s. */
  function countOf(n, plural) {
    return n + ' ' + (n === 1 ? plural.replace(/s$/, '') : plural);
  }

  /**
   * Ask for the slot names the variables list is built from, once per column.
   * Only worth doing for an object that has instance variables, named or dynamic.
   */
  function ensureEvalVariables(col) {
    if (col.tabData.slots !== undefined) return;
    if (!col.header || !(col.header.namedSize || col.header.dynamicCount)) return;
    if (col.evalVarsRequested) return;
    col.evalVarsRequested = true;
    post({ command: 'fetchTab', columnId: col.id, oop: col.oop, tab: 'slots', from: 1 });
  }

  function renderEvalVariables(col) {
    var groups = evalVariableGroups(col);
    var html = '<div class="eval-vars"><div class="eval-vars-list">';
    for (var g = 0; g < groups.length; g++) {
      html += '<div class="eval-var-owner">' + esc(groups[g].owner) + '</div>';
      for (var v = 0; v < groups[g].vars.length; v++) {
        var item = groups[g].vars[v];
        html +=
          '<div class="eval-var" data-var="' +
          esc(item.name) +
          '" title="' +
          esc(item.name + (item.className ? ' \u2014 ' + item.className : '')) +
          '. Click to insert into the expression.">' +
          '<span class="eval-var-name">' +
          esc(item.name) +
          '</span>' +
          '<span class="eval-var-class">' +
          esc(item.className) +
          '</span>' +
          '<button class="eval-var-copy" data-copy-var="' +
          esc(item.name) +
          (item.isExpression ? '" data-copy-what="Expression' : '') +
          '" title="Copy this ' +
          (item.isExpression ? 'expression' : 'name') +
          '">' +
          JasperSymbols.copy +
          '</button>' +
          '</div>';
      }
    }
    return html + '</div></div>';
  }

  function renderEval(col) {
    var pane = col.el.contentPane;
    // A chord left half-typed when the tab was switched away is not still
    // waiting for its second key when the pane comes back.
    evalPaneFor(col).disarm();
    pane.innerHTML =
      '<div class="eval">' +
      '<div class="toolbar">' +
      '<button class="btn" data-eval="display">Display It</button>' +
      '<button class="btn" data-eval="execute">Execute It</button>' +
      '<button class="btn" data-eval="inspect">Inspect It</button>' +
      '<span class="eval-hint">' +
      chordLegend() +
      '</span>' +
      '</div>' +
      '<div class="eval-body">' +
      '<div class="eval-editor">' +
      // The clear button sits inside the box's own top-right corner and appears
      // only once there is something to clear — the affordance the debugger's
      // eval bar and the list filters already use.
      '<div class="eval-input-wrap">' +
      '<textarea class="eval-input" spellcheck="false"></textarea>' +
      '<button class="clear-btn" data-eval-clear="1" tabindex="-1" title="Clear">' +
      JasperSymbols.close +
      '</button>' +
      '</div>' +
      '<div class="eval-out' +
      (col.evalOut && !col.evalOut.ok ? ' error' : '') +
      '">' +
      evalOutHtml(col) +
      '</div>' +
      '</div>' +
      renderEvalVariables(col) +
      '</div>' +
      '</div>';
    // Every key this pane answers to is advertised WITHOUT costing a pixel of layout: the chord
    // legend already had a line, the rest ride on tooltips and on the placeholder, which occupies
    // space the empty box was spending on nothing. The wording is the shared pane's, so this tab and
    // the debugger's cannot describe the same gesture differently.
    EvaluatePane.applyLabels(pane);
    ensureEvalVariables(col);
    var input = pane.querySelector('.eval-input');
    input.value = col.evalText;
    showClearWhenTyped(col);
    input.addEventListener('input', function () {
      col.evalText = input.value;
      showClearWhenTyped(col);
    });
    pane.querySelector('.eval').addEventListener('keydown', function (ev) {
      evalPaneFor(col).keydown(ev);
    });
    input.addEventListener('blur', function () {
      evalPaneFor(col).disarm();
    });
  }

  /** Draw the answer (or the error) in place, leaving the box, its caret and its focus alone. */
  function renderEvalOut(col) {
    var out = col.el.contentPane.querySelector('.eval-out');
    if (!out) return;
    out.innerHTML = evalOutHtml(col);
    out.classList.toggle('error', !!(col.evalOut && !col.evalOut.ok));
  }

  /** The answer or the error, and Try again under a run the session refused. */
  function evalOutHtml(col) {
    var out = col.evalOut;
    if (!out) return '';
    return (
      esc(out.text) +
      (out.retry ? '<div><button class="btn" data-action="retryEval">Try again</button></div>' : '')
    );
  }

  function setChordHint(col, html) {
    var hint = col.el.contentPane.querySelector('.eval-hint');
    if (!hint) return;
    hint.innerHTML = html;
    hint.classList.toggle('armed', !!col.chordArmed);
  }

  /**
   * Drop a name into the expression at the caret, and keep the caret after it.
   * Typing is the point of the list, so focus goes back to the textarea rather
   * than staying on the name that was clicked.
   */
  function insertVariable(col, name) {
    var input = col.el.contentPane.querySelector('.eval-input');
    if (!input) return;
    var at = input.selectionStart === null ? input.value.length : input.selectionStart;
    var to = input.selectionEnd === null ? at : input.selectionEnd;
    input.value = input.value.slice(0, at) + name + input.value.slice(to);
    col.evalText = input.value;
    var caret = at + name.length;
    input.focus();
    input.setSelectionRange(caret, caret);
  }

  /**
   * Redraw only the variables list. The rest of the pane is left alone on
   * purpose: rebuilding it would swap out the textarea under a user who may be
   * mid-expression, taking their caret and focus with it.
   */
  function refreshEvalVariables(col) {
    var vars = col.el.contentPane.querySelector('.eval-vars');
    if (!vars) return;
    vars.outerHTML = renderEvalVariables(col);
  }

  /** The clear button is offered only when there is an expression to clear. */
  function showClearWhenTyped(col) {
    var wrap = col.el.contentPane.querySelector('.eval-input-wrap');
    if (wrap) wrap.classList.toggle('has-text', col.evalText.length > 0);
  }

  // ── Context menu ──────────────────────────

  function rowContext(col, rowIndex) {
    var rows = col.tabData[col.activeTab];
    if (!rows || !rows[rowIndex]) return null;
    var row = rows[rowIndex];
    var kind = rowKindFor(col.activeTab, row);
    return {
      columnId: col.id,
      rowIndex: rowIndex,
      oop: row.oop,
      label: row.label,
      value: row.value,
      kind: kind,
      index: row.index,
      keyOop: row.keyOop,
      name: dynamicName(row),
      className: row.className,
      editable: canChange(col) && !!kind && writableRow(kind, row),
      removeBy: removeByFor(col, row),
    };
  }

  /**
   * How Remove would take this row out — `index`, `element`, `key`, or
   * `dynamic` for a dynamic instance variable — or null when it can't.
   */
  function removeByFor(col, row) {
    if (!canChange(col)) return null;
    var by = col.header.removeKind;
    var tab = col.activeTab;
    if (tab === 'slots') return row.dynamic ? 'dynamic' : null;
    if (by === 'index') return tab === 'items' && row.index > 0 ? by : null;
    if (by === 'element') return tab === 'items' ? by : null;
    if (by === 'key') return tab === 'entries' && row.keyOop ? by : null;
    return null;
  }

  /** A printString short enough to name a row in a confirmation. */
  function briefly(text) {
    var s = String(text);
    return s.length > 60 ? s.slice(0, 60) + '\u2026' : s;
  }

  function removeDescription(t) {
    if (t.removeBy === 'index') return 'element ' + t.index + ' (' + briefly(t.value) + ')';
    if (t.removeBy === 'key') return 'key ' + briefly(t.label);
    if (t.removeBy === 'dynamic') return 'dynamic instance variable ' + briefly(t.label);
    return briefly(t.value);
  }

  /**
   * Open the row menu at the cursor, clamped so it stays inside the window.
   *
   * The clamp is not cosmetic: right-clicking a row near the right or bottom
   * edge — which is most of the rows in a short column, and every row in the
   * rightmost one — placed part or all of the menu outside the webview, where
   * it cannot be clicked. Measured after `display` is set, because an element
   * that is still `none` has no size to clamp against. The Enhanced Inspector's
   * menu does the same, with the same 4px margin.
   */
  function showCtxMenu(x, y, target) {
    ctxTarget = target;
    var rows = target.selection;
    var one = rows.length === 1;
    showCtxItem('inspect', one);
    showCtxItem('dive', one);
    showCtxItem('references', one);
    showCtxItem('rootPath', one);
    var scanSep = ctxMenu.querySelector('[data-scan-sep]');
    if (scanSep) scanSep.style.display = one ? '' : 'none';
    showCtxItem('inspectKey', one && !!target.keyOop);
    showCtxItem('diveKey', one && !!target.keyOop);
    showCtxItem('edit', one && target.editable);
    showCtxItem(
      'remove',
      rows.every(function (t) {
        return t.removeBy && t.removeBy === target.removeBy;
      }),
    );
    showCtxItem(
      'browse',
      rows.every(function (t) {
        return t.className === target.className;
      }),
    );
    ctxMenu.style.display = 'block';
    var w = ctxMenu.offsetWidth || 80;
    var h = ctxMenu.offsetHeight || 30;
    ctxMenu.style.left = Math.max(0, Math.min(x, window.innerWidth - w - 4)) + 'px';
    ctxMenu.style.top = Math.max(0, Math.min(y, window.innerHeight - h - 4)) + 'px';
  }

  function showCtxItem(action, shown) {
    var item = ctxMenu.querySelector('[data-action="' + action + '"]');
    if (item) item.style.display = shown ? '' : 'none';
  }

  function hideCtxMenu() {
    ctxMenu.style.display = 'none';
    ctxTarget = null;
  }

  /**
   * The rows a right-click acts on: every selected row when the row clicked is
   * one of them, otherwise that row alone. In the order the table shows them.
   */
  function selectionFor(col, tr, clicked) {
    if (!tr.classList.contains('selected')) return [clicked];
    var picked = [];
    col.el.contentPane.querySelectorAll('tr.selected[data-row]').forEach(function (r) {
      var t = rowContext(col, Number(r.dataset.row));
      if (t) picked.push(t);
    });
    return picked.length ? picked : [clicked];
  }

  /**
   * Select a row as a list does: a click selects it alone, Ctrl (Cmd on macOS)
   * adds or takes it out, Shift selects the run from the last row clicked,
   * among the rows shown. A right-click on a selected row keeps the selection,
   * so the menu can act on all of it.
   */
  function selectRow(col, tr, ev) {
    var shown = Array.prototype.filter.call(tr.parentElement.children, function (r) {
      return r.hasAttribute('data-row');
    });
    var row = Number(tr.dataset.row);
    if (ev.button !== 0) {
      if (tr.classList.contains('selected')) return;
    } else if (ev.shiftKey && col.anchorRow !== null) {
      var from = shown.findIndex(function (r) {
        return Number(r.dataset.row) === col.anchorRow;
      });
      if (from >= 0) {
        // Shift+click would otherwise also select the text between the two clicks.
        ev.preventDefault();
        var to = shown.indexOf(tr);
        if (!(ev.ctrlKey || ev.metaKey)) clearSelection(shown);
        for (var i = Math.min(from, to); i <= Math.max(from, to); i++) {
          shown[i].classList.add('selected');
        }
        return;
      }
    } else if (ev.ctrlKey || ev.metaKey) {
      tr.classList.toggle('selected');
      col.anchorRow = row;
      return;
    }
    clearSelection(shown);
    tr.classList.add('selected');
    col.anchorRow = row;
  }

  function clearSelection(rows) {
    rows.forEach(function (r) {
      r.classList.remove('selected');
    });
  }

  /**
   * The Meta tab's selector rows get their own one-item menu. They are
   * `.method-item` divs, not `tr[data-row]`, so without this they fell through
   * to VS Code's own webview menu — Cut / Copy / Paste, all three meaningless
   * over a selector and none of them a way to reach the method.
   *
   * Deliberately NOT suppressed panel-wide: the Definition and Comment sub-tabs
   * render selectable <pre> text, and Copy is exactly what is wanted there.
   */
  function showMethodCtxMenu(x, y, target) {
    methodCtxTarget = target;
    methodCtxMenu.style.display = 'block';
    var w = methodCtxMenu.offsetWidth || 120;
    var h = methodCtxMenu.offsetHeight || 30;
    methodCtxMenu.style.left = Math.max(0, Math.min(x, window.innerWidth - w - 4)) + 'px';
    methodCtxMenu.style.top = Math.max(0, Math.min(y, window.innerHeight - h - 4)) + 'px';
  }

  function hideMethodCtxMenu() {
    methodCtxMenu.style.display = 'none';
    methodCtxTarget = null;
  }

  /**
   * The column header and the Meta tab's header get a menu of their own. They
   * are read-only labels, so the host's own menu offered Cut and Paste that did
   * nothing there. Copy takes the piece right-clicked -- the class name, the
   * label, the oop, one info-bar fact -- and falls back to the class name for
   * the space between them; the scans act on the column's object.
   */
  function showHeaderCtxMenu(x, y, target) {
    headerCtxTarget = target;
    headerCtxMenu.style.display = 'block';
    var w = headerCtxMenu.offsetWidth || 80;
    var h = headerCtxMenu.offsetHeight || 30;
    headerCtxMenu.style.left = Math.max(0, Math.min(x, window.innerWidth - w - 4)) + 'px';
    headerCtxMenu.style.top = Math.max(0, Math.min(y, window.innerHeight - h - 4)) + 'px';
  }

  function hideHeaderCtxMenu() {
    if (!headerCtxMenu) return;
    headerCtxMenu.style.display = 'none';
    headerCtxTarget = null;
  }

  function runHeaderCtxAction(action) {
    var t = headerCtxTarget;
    hideHeaderCtxMenu();
    if (!t) return;
    if (action === 'copy') post({ command: 'copyText', text: t.text, what: t.what });
    if (action === 'references' || action === 'rootPath') {
      post({ command: 'referenceScan', scan: action, oop: String(t.oop), label: t.label });
    }
  }

  /** What Copy takes from a right-click at `el` in `col`'s header rows, or null
   *  when `el` is not in one of them. */
  function headerCopyTarget(col, el) {
    var region = el.closest('.header, .meta-head, .meta-info-bar');
    if (!region) return null;
    if (el.closest('.header-oop')) return { text: String(col.oop), what: 'OOP' };
    if (el.closest('.obj-label')) {
      return { text: col.el.root.querySelector('.header .obj-label').textContent, what: 'Label' };
    }
    var fact = region.classList.contains('meta-info-bar') ? el.closest('span') : null;
    var strong = fact && fact.querySelector('strong');
    if (strong) {
      var what = fact.textContent.slice(0, fact.textContent.indexOf(':'));
      return { text: strong.textContent, what: what };
    }
    var metaName = region.querySelector('.meta-class-name');
    var className = metaName || col.el.root.querySelector('.header .obj-class');
    return { text: className.textContent, what: 'Class name' };
  }

  function runMethodCtxAction(action) {
    var t = methodCtxTarget;
    hideMethodCtxMenu();
    if (!t) return;
    if (action === 'browseMethod') {
      post({
        command: 'browseMethod',
        oop: t.oop,
        selector: t.selector,
        isMeta: t.isMeta,
      });
    }
  }

  function runCtxAction(action) {
    var t = ctxTarget;
    hideCtxMenu();
    if (!t) return;
    var col = Columns.get(t.columnId);
    if (action === 'inspect') {
      post({ command: 'inspectRow', sourceColumnId: t.columnId, oop: t.oop, label: t.label });
    } else if (action === 'dive') {
      if (col) dive(col, t.oop, t.label);
    } else if (action === 'inspectKey') {
      post({
        command: 'inspectRow',
        sourceColumnId: t.columnId,
        oop: t.keyOop,
        label: keyLabel(t),
      });
    } else if (action === 'diveKey') {
      if (col) dive(col, t.keyOop, keyLabel(t));
    } else if (action === 'edit') {
      if (col) beginEdit(col, t.rowIndex);
    } else if (action === 'remove') {
      if (!col || !t.removeBy) return;
      var changing = t.selection.some(function (r) {
        return refuseIfChanging(col, r.kind, r);
      });
      if (changing) return;
      var removed =
        t.selection.length === 1
          ? 'Removed ' + removeDescription(t.selection[0])
          : 'Removed ' + t.selection.length + ' rows';
      postWrite(removed, "Couldn't remove", {
        command: 'removeRow',
        columnId: col.id,
        oop: col.oop,
        by: t.removeBy,
        rows: t.selection.map(function (r) {
          return {
            index: r.index,
            rowOop: r.oop,
            keyOop: r.keyOop,
            name: r.name,
            description: removeDescription(r),
          };
        }),
        from: col.className,
        committed: col.header.committed,
      });
    } else if (action === 'copyValue') {
      copyEach(t.selection, 'value', 'printString', 'printStrings');
    } else if (action === 'copyOop') {
      copyEach(t.selection, 'oop', 'OOP', 'OOPs');
    } else if (action === 'browse') {
      post({ command: 'browseClass', oop: t.oop });
    } else if (action === 'references' || action === 'rootPath') {
      post({ command: 'referenceScan', scan: action, oop: String(t.oop), label: t.value });
    }
  }

  /** An entry's label is its key's printString; this names the key itself. */
  function keyLabel(t) {
    return 'key ' + t.label;
  }

  /** Copy one field of each row, one per line. */
  function copyEach(rows, field, one, many) {
    post({
      command: 'copyText',
      text: rows
        .map(function (r) {
          return String(r[field]);
        })
        .join('\n'),
      what: rows.length === 1 ? one : rows.length + ' ' + many,
    });
  }

  // ── Event wiring ──────────────────────────

  function wireEvents() {
    strip.addEventListener('click', function (ev) {
      var col = Columns.columnOf(ev.target);
      if (!col) return;
      Columns.focus(col);

      if (ev.target.closest('.col-close')) {
        Columns.close(col);
        return;
      }
      if (ev.target.closest('.col-bookmark')) {
        bookmarks.toggle(col);
        return;
      }
      if (ev.target.closest('.nav-back')) {
        navigate(col, -1);
        return;
      }
      if (ev.target.closest('.nav-fwd')) {
        navigate(col, 1);
        return;
      }
      // Only the column's own tab bar — the Meta tab's sub-tabs are styled with
      // the same class and would otherwise be caught here and activate nothing.
      var tab = ev.target.closest('.tab');
      if (tab && tab.parentElement === col.el.tabBar) {
        activateTab(col, tab.dataset.tab);
        return;
      }
      var revert = ev.target.closest('[data-revert]');
      if (revert) {
        var rows = col.tabData[col.activeTab];
        var row = rows && rows[Number(revert.dataset.revert)];
        if (!row) return;
        // Reverting an add removes the row; its structureResult keeps the place instead.
        if (row.revertible) rememberRowView(col, Number(revert.dataset.revert));
        // An added row that was then edited reverts the edit first; its add is
        // still offered afterwards.
        if (row.revertible) {
          var reverting = { index: row.index, keyOop: row.keyOop, name: dynamicName(row) };
          var kind = rowKindFor(col.activeTab, row);
          if (refuseIfChanging(col, kind, reverting)) return;
          noteRowChanging(
            col,
            kind,
            reverting,
            postWrite('Reverted ' + row.label, "Couldn't revert " + row.label, {
              command: 'revertSlot',
              columnId: col.id,
              oop: col.oop,
              kind: kind,
              index: row.index,
              keyOop: row.keyOop,
              name: reverting.name,
              valueOop: row.oop,
            }),
          );
        } else if (row.revertsAdd) {
          postWrite(
            'Took back the added ' + row.label,
            "Couldn't take back " + row.label,
            col.activeTab === 'entries'
              ? { command: 'revertAdd', columnId: col.id, oop: col.oop, keyOop: row.keyOop }
              : {
                  command: 'revertAdd',
                  columnId: col.id,
                  oop: col.oop,
                  rowOop: row.oop,
                  index: row.index,
                },
          );
        }
        return;
      }
      if (ev.target.closest('[data-add]')) {
        beginAdd(col);
        return;
      }
      if (ev.target.closest('[data-filter]')) {
        var inForce = col.filters[col.activeTab];
        post({
          command: 'openFilter',
          columnId: col.id,
          tab: col.activeTab,
          filter: inForce ? inForce.filter : undefined,
        });
        return;
      }
      if (ev.target.closest('[data-clear-filter]')) {
        delete col.filters[col.activeTab];
        post({ command: 'filterCleared', columnId: col.id, tab: col.activeTab });
        renderTab(col);
        return;
      }
      // Using a result is not cancelling the filter: the host keeps it and closes its box.
      if (col.filters[col.activeTab] && ev.target.closest('tr[data-row]')) {
        post({ command: 'keepFilter' });
      }
      var setting = ev.target.closest('[data-setting]');
      if (setting) {
        // An anchor, so stop the browser following its own `#` and scrolling
        // the column to the top under the note the user just clicked.
        ev.preventDefault();
        post({ command: 'openSetting', id: setting.dataset.setting });
        return;
      }
      var more = ev.target.closest('[data-more]');
      if (more) {
        loadMore(col, more.dataset.more === 'all');
        return;
      }
      if (ev.target.closest('[data-action="retryMore"]')) {
        var failed = col.moreFailed[col.activeTab];
        delete col.moreFailed[col.activeTab];
        loadMore(col, !!(failed && failed.all));
        renderTab(col);
        return;
      }
      if (ev.target.closest('[data-slot-sort]')) {
        slotSort = slotSort === 'name' ? 'definition' : 'name';
        renderTab(col);
        return;
      }
      var radix = ev.target.closest('[data-radix]');
      if (radix) {
        col.bytesRadix = Number(radix.dataset.radix);
        renderTab(col);
        return;
      }
      var metaTab = ev.target.closest('[data-metatab]');
      if (metaTab) {
        col.metaSubTab = metaTab.dataset.metatab;
        col.openSelector = null;
        renderTab(col);
        return;
      }
      var method = ev.target.closest('.method-item');
      if (method) {
        toggleMethod(col, method.dataset.selector);
        return;
      }
      if (ev.target.closest('[data-action="retryEval"]') && col.evalOut && col.evalOut.retry) {
        post({
          command: 'evaluate',
          columnId: col.id,
          oop: col.oop,
          expression: col.evalOut.retry.expression,
          mode: col.evalOut.retry.mode,
        });
        return;
      }
      if (ev.target.closest('[data-action="retryColumn"]')) {
        col.el.contentPane.innerHTML = '<div class="placeholder">Loading&#8230;</div>';
        post({
          command: 'diveHere',
          columnId: col.id,
          oop: col.oop,
          label: col.label,
          remember: false,
        });
        return;
      }
      if (ev.target.closest('[data-action="retryTab"]')) {
        activateTab(col, col.activeTab);
        return;
      }
      if (ev.target.closest('[data-action="retrySource"]')) {
        fetchOpenMethodSource(col);
        return;
      }
      var copyVar = ev.target.closest('[data-copy-var]');
      if (copyVar) {
        post({
          command: 'copyText',
          text: copyVar.dataset.copyVar,
          what: copyVar.dataset.copyWhat || 'Variable name',
        });
        return;
      }
      var useVar = ev.target.closest('[data-var]');
      if (useVar) {
        insertVariable(col, useVar.dataset.var);
        return;
      }
      if (ev.target.closest('[data-eval-clear]')) {
        evalPaneFor(col).clear();
        return;
      }
      var evalBtn = ev.target.closest('[data-eval]');
      if (evalBtn) {
        evalPaneFor(col).run(evalBtn.dataset.eval);
        return;
      }
    });

    // Double-click a row: drill into a NEW column to the right.
    strip.addEventListener('dblclick', function (ev) {
      var col = Columns.columnOf(ev.target);
      var tr = ev.target.closest ? ev.target.closest('tr[data-row]') : null;
      if (!col || !tr) return;
      var target = rowContext(col, Number(tr.dataset.row));
      if (target) {
        post({
          command: 'inspectRow',
          sourceColumnId: col.id,
          oop: target.oop,
          label: target.label,
        });
      }
    });

    strip.addEventListener('contextmenu', function (ev) {
      var col = Columns.columnOf(ev.target);
      if (!col) return;
      // Three kinds of right-clickable place, checked in order: a selector row,
      // the header rows, a table row. Anything else (the Definition/Comment
      // <pre>s, blank space) falls through to the host menu on purpose, because
      // selecting text and copying it is useful there.
      var methodEl = ev.target.closest ? ev.target.closest('.method-item') : null;
      if (methodEl) {
        ev.preventDefault();
        Columns.focus(col);
        hideCtxMenu();
        hideHeaderCtxMenu();
        showMethodCtxMenu(ev.clientX, ev.clientY, {
          oop: col.oop,
          selector: methodEl.dataset.selector,
          // The sub-tab the list is drawn from, the same test metaSourceKey makes:
          // a selector on both sides must browse to the side being looked at.
          isMeta: col.metaSubTab === 'classMethods',
        });
        return;
      }
      var header = headerCtxMenu && ev.target.closest ? headerCopyTarget(col, ev.target) : null;
      if (header) {
        ev.preventDefault();
        Columns.focus(col);
        hideCtxMenu();
        hideMethodCtxMenu();
        // Show References and Show Path to Root act on the column's own object.
        header.oop = col.oop;
        header.label = col.el.root.querySelector('.header .obj-label').textContent;
        showHeaderCtxMenu(ev.clientX, ev.clientY, header);
        return;
      }
      var tr = ev.target.closest ? ev.target.closest('tr[data-row]') : null;
      if (!tr) return;
      var target = rowContext(col, Number(tr.dataset.row));
      if (!target) return;
      target.selection = selectionFor(col, tr, target);
      ev.preventDefault();
      Columns.focus(col);
      hideMethodCtxMenu();
      hideHeaderCtxMenu();
      showCtxMenu(ev.clientX, ev.clientY, target);
    });

    ctxMenu.addEventListener('click', function (ev) {
      var item = ev.target.closest('[data-action]');
      if (item) runCtxAction(item.dataset.action);
    });

    methodCtxMenu.addEventListener('click', function (ev) {
      var item = ev.target.closest('[data-action]');
      if (item) runMethodCtxAction(item.dataset.action);
    });

    if (headerCtxMenu) {
      headerCtxMenu.addEventListener('click', function (ev) {
        var item = ev.target.closest('[data-action]');
        if (item) runHeaderCtxAction(item.dataset.action);
      });
    }

    document.addEventListener('click', function (ev) {
      if (!ctxMenu.contains(ev.target)) hideCtxMenu();
      if (!methodCtxMenu.contains(ev.target)) hideMethodCtxMenu();
      if (headerCtxMenu && !headerCtxMenu.contains(ev.target)) hideHeaderCtxMenu();
    });

    // Enter dives in place — the Jadeite idiom, kept distinct from the
    // double-click that opens a new column. Escape closes either context menu,
    // so one can be dismissed without clicking somewhere that means something else.
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        hideCtxMenu();
        hideMethodCtxMenu();
        hideHeaderCtxMenu();
        return;
      }
      if (ev.key !== 'Enter') return;
      // Enter inside any field, or on a focused link, belongs to that and not
      // to the row behind it — a link activated from the keyboard raises a
      // click of its own, which is what opens the setting.
      var tag = ev.target && ev.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'A') return;
      var col = Columns.get(Columns.focusedId());
      if (!col || col.editing) return;
      var tr = col.el.contentPane.querySelector('tr.selected[data-row]');
      if (!tr) return;
      var target = rowContext(col, Number(tr.dataset.row));
      if (target) dive(col, target.oop, target.label);
    });

    // Row selection: what Enter dives into, and what the row menu acts on.
    strip.addEventListener('mousedown', function (ev) {
      var tr = ev.target.closest ? ev.target.closest('tr[data-row]') : null;
      var col = tr && Columns.columnOf(tr);
      if (col) selectRow(col, tr, ev);
      showSelection();
    });
  }

  function loadMore(col, all) {
    var tab = col.activeTab;
    col.morePending[tab] = { all: all };
    post({
      command: 'fetchTab',
      columnId: col.id,
      oop: col.oop,
      tab: tab,
      from: (col.loadedRows[tab] || 0) + 1,
      all: all,
    });
  }

  function toggleMethod(col, selector) {
    if (col.openSelector === selector) {
      col.openSelector = null;
      renderTab(col);
      return;
    }
    col.openSelector = selector;
    if (col.methodSource[metaSourceKey(col, selector)] === undefined) fetchOpenMethodSource(col);
    else renderTab(col);
  }

  /** Ask for the open selector's source, showing Loading in place of any earlier failure. */
  function fetchOpenMethodSource(col) {
    col.methodSourceFailed = null;
    renderTab(col);
    post({
      command: 'fetchMethodSource',
      columnId: col.id,
      oop: col.oop,
      selector: col.openSelector,
      isClassSide: col.metaSubTab === 'classMethods',
    });
  }

  // ── Host messages ─────────────────────────

  function handleHostMessage(msg) {
    var col;
    switch (msg.command) {
      case 'bookmarked':
        bookmarks.setBookmarked(msg.oops, Columns.columns);
        return;
      case 'addRoot':
        Columns.addRoot(msg);
        return;
      case 'addChild':
        Columns.addChild(msg);
        return;
      case 'replaceColumn':
        col = Columns.get(msg.columnId);
        if (!col) return;
        populateColumn(col, msg);
        // populateColumn recomputes the column's title, but `focus` is the only
        // thing that posts one to the host, and an in-place dive (Enter, Dive
        // Here, Back/Forward) doesn't change which column has focus — so
        // without forcing it the editor tab would keep the previous object's
        // name until some other column was opened.
        Columns.focus(col, true);
        return;
      case 'tabData':
        col = acceptTabReply(msg);
        if (!col) return;
        rowsReadAgain(col);
        applyTabData(col, msg);
        return;
      case 'tabFailed':
        col = acceptTabReply(msg);
        if (!col) return;
        // Not read again, but the failure shows: a later read, or a refused change, tells the truth.
        rowsReadAgain(col);
        if (col.quietLoad === msg.tab) col.quietLoad = null;
        if (msg.tab === 'slots') col.evalVarsRequested = false;
        showEvent("Couldn't read the " + tabLabel(col, msg.tab) + ' tab: ' + msg.error, true);
        var pending = col.morePending[msg.tab];
        delete col.morePending[msg.tab];
        if (pending) col.moreFailed[msg.tab] = { error: msg.error, all: pending.all };
        if (col.activeTab !== msg.tab) return;
        // A later page that failed keeps the rows already read.
        if (col.tabData[msg.tab] !== undefined) renderTab(col);
        else renderTabFailed(col, msg.error);
        return;
      case 'evalResult':
        col = Columns.get(msg.columnId);
        if (!col) return;
        col.evalOut = { ok: msg.ok, text: msg.text, retry: msg.retry || null };
        showEvent(msg.ok ? 'Evaluated.' : 'Evaluation failed: ' + msg.text, !msg.ok);
        // Update the OUTPUT only. Re-rendering the whole pane here swapped the textarea out from
        // under the user on every run, taking the caret and the focus with it — so after
        // Shift+Enter the keyboard was nowhere and the next keystroke went to the panel rather than
        // the box. This is the hazard refreshEvalVariables already avoids for the variables list;
        // the result has the same claim on being drawn in place.
        if (col.activeTab === 'eval') renderEvalOut(col);
        return;
      case 'setSlotResult':
        col = Columns.get(msg.columnId);
        if (col) settleRowChange(col, msg);
        if (!col || col.oop !== msg.oop) return;
        reportResult(msg);
        // A failure changed nothing on the stone — just redraw, which closes the
        // inline editor and surfaces the error.
        if (msg.ok) applyChange(col, msg.header);
        else {
          col.editError = msg.error;
          renderTab(col);
        }
        return;
      case 'rereadAll':
        // The transaction view was replaced (an abort, say): every column may be
        // stale. The host reads each one again, header and open tab.
        showEvent('Read every column again: the transaction changed.', false);
        post({
          command: 'rereadColumns',
          columns: Columns.columns.map(function (c) {
            return {
              columnId: c.id,
              oop: c.oop,
              tab: c.activeTab,
              through: c.loadedRows[c.activeTab] || 0,
            };
          }),
        });
        return;
      case 'columnReread':
        col = Columns.get(msg.columnId);
        if (!col || col.oop !== msg.oop) return;
        // The host follows this with the open tab's rows, so nothing is asked
        // for here; every other tab is read again when it is next opened.
        if (msg.header) applyHeader(col, msg.header);
        col.tabData = Object.create(null);
        col.loadedRows = Object.create(null);
        col.quietLoad = PAGED_TABS[col.activeTab] ? col.activeTab : null;
        return;
      case 'setFilter':
        col = Columns.get(msg.columnId);
        if (!col) return;
        if (msg.filter)
          col.filters[msg.tab] = { filter: msg.filter, match: new RegExp(msg.source, 'i') };
        else delete col.filters[msg.tab];
        if (col.activeTab === msg.tab && col.tabData[msg.tab]) renderTab(col);
        return;
      case 'structureResult':
        col = Columns.get(msg.columnId);
        // Dropped once the column shows another object: its header is not this one's.
        if (!col || col.oop !== msg.oop) return;
        if (col.adding) col.adding.pending = false;
        // Noted now, not when the change was asked for: a cancelled Remove sends nothing back.
        // Rows came or went, so whatever sits where the selection was was never picked.
        rememberRowView(col, null);
        if (msg.ok && msg.note) {
          takeWrite(msg.requestId);
          showEvent(
            'Removal stopped partway.' + (COMMIT_TEXT[msg.commit] || '') + ' ' + msg.note,
            true,
          );
        } else reportResult(msg);
        if (msg.ok) {
          applyChange(col, msg.header);
          // A removal the stone stopped partway: the rows read again show what went, this says why.
          if (msg.note) col.editError = msg.note;
        } else {
          col.editError = msg.error;
          renderTab(col);
        }
        return;
      case 'methodSource':
        col = Columns.get(msg.columnId);
        if (!col) return;
        col.methodSource[(msg.isClassSide ? 'class' : 'instance') + ':' + msg.selector] =
          msg.source;
        if (col.activeTab === 'meta') renderTab(col);
        return;
      case 'methodSourceFailed':
        col = Columns.get(msg.columnId);
        if (!col) return;
        col.methodSourceFailed = {
          key: (msg.isClassSide ? 'class' : 'instance') + ':' + msg.selector,
          error: msg.error,
        };
        if (col.activeTab === 'meta') renderTab(col);
        return;
    }
  }

  /**
   * The column a tab reply is for, or null when the column has since moved to
   * another object: a print runs without blocking, so Back or Dive can land
   * while it does, and its text must not be kept as the new object's.
   */
  function acceptTabReply(msg) {
    var col = Columns.get(msg.columnId);
    if (!col) return null;
    if (msg.tab === 'print' && col.printPendingOop === msg.oop) col.printPendingOop = null;
    return msg.oop === col.oop ? col : null;
  }

  /** Merge a page into the tab's accumulated data, then draw it. */
  function applyTabData(col, msg) {
    delete col.morePending[msg.tab];
    delete col.moreFailed[msg.tab];
    // Whether THIS read stopped at the ceiling, and what one click is worth,
    // recorded against the tab the reply is FOR. Replaced by every reply for
    // that tab, so the note disappears as soon as a later click reaches the end
    // of the object — and kept per tab, because a column's tabs page at
    // different sizes and hit their ceilings independently: the Items tab must
    // not come back from a switch showing what the Bytes tab stopped at. Keyed
    // by a tab name off the wire, hence prototype-less; see populateColumn.
    col.stoppedAtLimit[msg.tab] = msg.stoppedAtLimit === true;
    if (msg.loadAllRows) col.loadAllRows[msg.tab] = msg.loadAllRows;
    if (msg.tab === 'print') {
      col.tabData.print = msg.text;
      col.printCutShortAt = msg.cutShortAt || 0;
    } else if (msg.tab === 'meta') {
      col.tabData.meta = msg.meta;
    } else if (msg.tab === 'bytes') {
      var bytes = msg.from > 1 ? (col.tabData.bytes || []).concat(msg.bytes) : msg.bytes;
      col.tabData.bytes = bytes;
      col.loadedRows.bytes = bytes.length;
    } else {
      var rows = msg.from > 1 ? (col.tabData[msg.tab] || []).concat(msg.rows) : msg.rows;
      col.tabData[msg.tab] = rows;
      col.loadedRows[msg.tab] = rows.length;
    }
    reportLoad(col, msg.tab);
    // Asked for once per read: a change or an abort may throw these rows away again.
    if (msg.tab === 'slots') col.evalVarsRequested = false;
    if (col.activeTab === msg.tab) renderTab(col);
    // The evaluation pane builds its variables list out of the Slots rows, so
    // a page that lands while it is open fills that list in.
    else if (col.activeTab === 'eval' && msg.tab === 'slots') refreshEvalVariables(col);
  }

  // ── Status line ───────────────────────────
  //
  // One line under the columns: on the left what is selected in the column you
  // are working in, on the right the last thing that happened. Errors also show
  // where they happened; this puts them where the eye already is.

  var COMMIT_TEXT = {
    committed: ' Committed.',
    skipped: ' Not committed yet.',
    deferred: ' It commits when the running code finishes.',
    failed: ' Auto-commit failed.',
  };

  function buildStatusLine(el) {
    if (!el) return null;
    el.innerHTML = '<span class="status-selection"></span><span class="status-event"></span>';
    el.setAttribute('role', 'status');
    return {
      selection: el.querySelector('.status-selection'),
      event: el.querySelector('.status-event'),
    };
  }

  function showEvent(text, isError) {
    if (!statusLine) return;
    statusLine.event.textContent = text;
    statusLine.event.classList.toggle('error', !!isError);
  }

  function showSelection() {
    if (!statusLine) return;
    var col = Columns.get(Columns.focusedId());
    statusLine.selection.textContent = col ? selectionText(col) : '';
  }

  function selectionText(col) {
    var picked = col.el.contentPane.querySelectorAll('tr.selected[data-row]');
    if (picked.length > 1) return picked.length + ' rows selected';
    var t = picked.length === 1 ? rowContext(col, Number(picked[0].dataset.row)) : null;
    return t ? 'Selected ' + t.label + ' \u2014 ' + briefly(t.value) : '';
  }

  /**
   * Send a write, keeping what to say when its answer comes back. Writes don't
   * wait for each other, so answers can arrive in any order: each carries an id
   * the panel echoes, and the answer is matched to its own write by that.
   */
  var nextRequestId = 1;
  var pendingWrites = Object.create(null);

  function postWrite(done, failed, msg) {
    var id = nextRequestId++;
    pendingWrites[id] = { done: done, failed: failed };
    msg.requestId = id;
    post(msg);
    return id;
  }

  function takeWrite(id) {
    var expected = pendingWrites[id] || { done: 'Done', failed: 'Failed' };
    delete pendingWrites[id];
    return expected;
  }

  function reportResult(msg) {
    var expected = takeWrite(msg.requestId);
    if (msg.ok) {
      showEvent(expected.done + '.' + (COMMIT_TEXT[msg.commit] || ''), msg.commit === 'failed');
    } else showEvent(expected.failed + ': ' + msg.error, true);
  }

  /**
   * How much of a paged tab is loaded, after a read the user asked for. A tab
   * read again after a change or an abort stays quiet, so the line keeps saying
   * what changed.
   */
  function reportLoad(col, tab) {
    if (col.quietLoad === tab) {
      col.quietLoad = null;
      return;
    }
    if (!PAGED_TABS[tab]) return;
    showEvent(
      'Loaded ' +
        (col.loadedRows[tab] || 0).toLocaleString('en-US') +
        ' of ' +
        totalFor(col, tab).toLocaleString('en-US') +
        ' ' +
        tab + // each paged tab's id is also the noun for its rows
        '.',
      false,
    );
  }

  function rowLabel(col, rowIndex) {
    var rows = col.tabData[col.activeTab];
    return rows && rows[rowIndex] ? rows[rowIndex].label : 'the value';
  }

  function tabLabel(col, tab) {
    var shown = tabsFor(col.header).filter(function (t) {
      return t.id === tab;
    })[0];
    return shown ? shown.label : tab;
  }

  // ── Init ──────────────────────────────────

  function init(opts) {
    // Panel-wide display state starts at its default for each new panel. The
    // module is loaded once per webview, so this is the panel's own slate.
    slotSort = 'name';
    strip = opts.strip;
    ctxMenu = opts.ctxMenu;
    methodCtxMenu = opts.methodCtxMenu;
    // Optional so a harness that only drives the rows need not build it.
    headerCtxMenu = opts.headerCtxMenu || null;
    statusLine = buildStatusLine(opts.statusLine);
    vscode = opts.vscode;
    PAGE_SIZE = opts.pageSize;
    bookmarks = (opts.columnBookmarks || ColumnBookmarks).create({
      icons: opts.bookmarkIcons,
      post: post,
    });

    Columns = (opts.millerColumns || MillerColumns).createColumnStrip({
      strip: strip,
      postMessage: post,
      defaultWidth: opts.defaultColumnWidth,
      minWidth: opts.minColumnWidth,
      buildColumnDom: createColumnDom,
      populate: populateColumn,
      onFocus: showSelection,
      makeState: function () {
        return {
          header: null,
          activeTab: null,
          tabData: Object.create(null),
          loadedRows: Object.create(null),
          history: [],
          historyIndex: -1,
          evalText: '',
          evalOut: null,
          metaSubTab: 'instanceMethods',
          metaRenderedSubTab: null,
          openSelector: null,
          methodSource: Object.create(null),
          // The source read that failed, { key, error }, kept apart so opening it again reads it again.
          methodSourceFailed: null,
          bytesRadix: 16,
          chordArmed: false,
          evalVarsRequested: false,
          stoppedAtLimit: Object.create(null),
          loadAllRows: Object.create(null),
          // By tab: whether a Load more asked for all, while it is out, and why one failed.
          morePending: Object.create(null),
          moreFailed: Object.create(null),
          // The cap the Print tab's text stopped at, or 0 when it is whole.
          printCutShortAt: 0,
          // The object a print was asked for and has not answered yet.
          printPendingOop: null,
          restoreScrollTop: 0,
          restoreSelectedRow: null,
          editing: null,
          editError: null,
          // The Add editor's text while it is open: { key, value }.
          adding: null,
          // Per tab, the filter in force: { filter, match }, where match is the RegExp the host
          // compiled from it.
          filters: Object.create(null),
          // The row a Shift+click selects from: the last one clicked.
          anchorRow: null,
        };
      },
    });

    wireEvents();
    window.addEventListener('message', function (ev) {
      handleHostMessage(ev.data);
    });
    post({ command: 'ready' });
    return {
      // Exposed for tests: the strip and the pure decisions above.
      columns: Columns,
      tabsFor: tabsFor,
      handleHostMessage: handleHostMessage,
    };
  }

  var root = typeof globalThis !== 'undefined' ? globalThis : window;
  root.BasicInspectorView = { init: init, tabsFor: tabsFor };
})();
