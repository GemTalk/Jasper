# GemStone Search (issue #378) — design

Global "search anything browsable" for the GemStone IDE — the Jasper answer to Pharo's
**Spotter** and IntelliJ's **Search Everywhere**, built to feel native to a VS Code user.

> **History.** This feature began as a native `vscode.QuickPick` (`omniSearchController.ts`) and grew
> a webview UI alongside it. In #428 the QuickPick UI (`ui: "quickpick"`) and its controller were
> **removed**, leaving two webview surfaces — the docked bottom-panel view (`ui: "panel"`, default)
> and the editor-tab **Spotter** (`ui: "spotter"`). Both drive the single, `vscode`-free
> `omniEngine.ts`, so there is exactly one search path. This document describes the shipped design;
> where the QuickPick shaped a decision it's called out as origin, not current behaviour.

> **Name & home (settled).** The feature is **GemStone Search** everywhere — the command title, the
> settings-page section, the panel/Spotter title, the bottom-panel tab, the status-bar button, error
> toasts, tooltips, and throughout this document. The name keeps the GemStone brand on the panel strip
> next to Terminal / Output, where a generic name would say nothing about which extension owns it. The
> code still uses the `omniSearch` identifier prefix — the `client/src/omniSearch/` module, the
> `OmniSearch*` classes, and the `gemstone.omniSearch.*` setting keys — because those keys live in
> users' `settings.json` and renaming them would break existing configuration for no user-visible gain.
> The command itself was renamed to `gemstone.search` (commands are not persisted in user config, so the
> old `omniSearch` name there was pure internal drift with no compatibility cost). Treat `omniSearch` as
> an internal identifier, not a second name. This design note **stays in the repo** next to the code it describes rather than moving to an
> external support doc, so it is reviewed and kept in sync in the same change as the code (both
> decisions resolve #428 / [#447](https://github.com/GemTalk/Jasper/issues/447)).

## Prior art that shaped the design

- **Pharo Spotter (GTSpotter):** one unified search field over a **processor-per-category** model
  (classes, methods, implementors, …), results grouped by category, keyboard-first (Cmd+Enter / Cmd+/).
  → We adopt the _provider-per-category_ model.
- **IntelliJ Search Everywhere:** double-Shift; **Tab** cycles category scopes (Classes / Symbols /
  Actions / All); recent items when empty. → We adopt _scope switching_ (as labeled tabs) and
  (deferred) recents.
- **Apple Spotlight:** single field, instant grouped results, a "top hit", keyboard-first.
  → Instant (debounced), keyboard-first, relevance-ranked.
- **VS Code Quick Open / Command Palette:** the muscle memory a VS Code user already has —
  fuzzy filter, `$(icon)` per row, keyboard nav. → The original QuickPick built directly on this; the
  webview keeps the same feel (fuzzy filter, keyboard-first, theming) with more chrome than a
  QuickPick title bar allows.

## Key decisions

1. **Webview UIs over a pure `vscode.QuickPick`.** The basic implementation shipped as a native
   QuickPick (least code/risk, exact Quick-Open feel). It was then superseded by a webview because the
   QuickPick title bar can't render labeled scope tabs, our own case-correct match highlights, an
   always-on case indicator, or a source-preview pane — all of which the issue's Pharo-Spotter
   screenshots call for. The two shipped surfaces are:
   - **`ui: "panel"` (default)** — a docked bottom-panel webview view (next to Terminal / Output).
     A tool that stays put: no pin, no auto-close; activating a result opens it in the editor area
     ABOVE the panel.
   - **`ui: "spotter"`** — an editor-tab webview that behaves like a dialog (closes on focus-out / on
     picking a result) unless **pinned** (📌), which keeps it open and switches activation to
     open-beside.

   Both share their HTML, tab/placeholder chrome, and engine-message plumbing via `omniSearchShared.ts`
   and drive the same `omniEngine.ts`.

2. **Provider-per-category model** (mirrors Spotter processors). `OmniProvider` = `{ category,
prime?, search(query, cfg, token) }`. Providers in the default fan-out: **Classes, Methods,
   Dictionaries, Globals**; plus the **explicit-only** **Source, Literals, Class Categories, Settings**
   (see #3).
   Adding a category is a new provider — no engine change. (An Open Editors provider shipped initially
   but was **dropped** — the open-tab list is tiny and VS Code's own Open Editors view covers it.)

3. **Load-once vs per-query vs lazy vs explicit-only providers** (performance — search runs on every
   keystroke):
   - _Classes_, _Dictionaries_, _Globals_: enumerate the stone **once** when the UI opens, via the
     provider's `prime()` (`getAllClassNames` / `getDictionaryNames` / `getAllGlobalNames`), then match
     **client-side**. Those three loads are image-wide **synchronous GCI executes**, so reloading them
     is never done on a background path: a **hidden** docked panel that hears a session sync only marks
     its corpora stale (`syncPending`) and rebuilds on the next reveal or search — the same `visible`
     gate `onConfigChanged` uses. A visible panel still refreshes live, except on the Settings tab (below).
   - Keeping those cached corpora honest between primes — **who announces what**:

     | Change in the image                                 | Hook                                                                                                | Cost                                                                                                                                                                                                 |
     | --------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
     | A class compiled locally                            | `notifyClassCompiled` → `applyChange`                                                               | re-fetch that ONE class name                                                                                                                                                                         |
     | A class removed (Explorer → Remove Class)           | `notifyClassRemoved` → `applyChange`, fired **once per class** because the delete takes the subtree | re-fetch per name; the lookup comes back empty and the entry drops                                                                                                                                   |
     | Dictionary add / remove / rename                    | `onSymbolListChanged` → `notifySessionSynced`                                                       | full `resync`                                                                                                                                                                                        |
     | Commit / abort / file-in                            | `notifySessionSynced`                                                                               | full `resync`, deferred while hidden or on the Settings tab                                                                                                                                          |
     | The user presses ⟳ / runs `gemstone.search.refresh` | `refresh`                                                                                           | the session's cached `ClassOrganizer` is dropped first, then a full reload + the references list; the reload (not the drop) is deferred while the docked panel is collapsed, and on the Settings tab |

     Everything else — a global created by evaluating code, a class or method compiled by a workspace
     doit, a class removed by another session — announces nothing this panel can listen for, so short of
     a commit or abort it is not picked up at all. That staleness window is by design but it has no
     upper bound, which is why the **⟳ refresh** exists: it is the user's way to close it on demand,
     without inventing a polling scheme or making every doit fire a corpus reload
     ([#517](https://github.com/GemTalk/Jasper/issues/517)). It clears any deferred sync rather than
     paying for both, and it drops the session's cached `ClassOrganizer` (see
     `queries/classOrganizer.ts`) before reloading anything: Source, Literals and the
     senders/references pivot all run through that organizer, whose class list is a snapshot taken
     once per session. Commit, abort and Jasper's own class compile drop it too; a class created by
     executing `subclass:` in a workspace does neither, which is exactly the gap the ⟳ closes. Pressing ⟳ in the chrome is never deferred — the click proves someone is looking —
     but running the command while the docked panel is COLLAPSED is: its view is disposed, so the reload
     would pay three image-wide executes to post results to nobody. That request is remembered
     (`refreshPending`) and paid on the next reveal, so the panel you come back to is the fresh one you
     asked for. On the **Settings** tab, `prime`, `refresh` and `resync` load no corpus; they only
     note the load as owed. ⟳ still drops the `ClassOrganizer` at once, since Senders, Class Hierarchy
     and the refactorings read it too. Settings reads nothing from the stone but regex
     support (still re-checked, so `.*` is right), so nobody should wait for those image-wide executes
     while looking at it. The next search on another tab pays the owed load first, with the panel
     showing busy, and a search typed meanwhile waits for it
     ([#1053](https://github.com/GemTalk/Jasper/issues/1053)). The control lives in the webview chrome (so both surfaces have it) AND in the view's
     title bar (so it is discoverable where VS Code users look for a refresh).

     It is a SEPARATE engine call from `resync`, not the same one wired to a button, and the difference
     is the pivot. `resync` deliberately leaves a references list alone — a commit is not a request to
     disturb what you are reading — but that made the ⟳ look like a dead button for anyone who happened
     to have one open: the corpora reloaded silently and the stale senders stayed on screen. So
     `refresh` re-asks the stone who references the row the pivot was taken from (keeping whatever
     filter is typed into it), and if that row is gone — its method or class deleted — it leaves the
     pivot rather than keep showing senders of nothing.

   - _Methods_: the selector space is too large to preload, so this provider queries the stone
     **per search term** (debounced, min query length `methodMinQueryLength`), reusing the
     `searchSelectorsAsync` machinery. That scan is **bounded and ranked**: it walks every selector of every
     class in the symbol list, sorting matches into three tiers — the selector IS the term, STARTS WITH
     it, merely CONTAINS it — and returns them in that order, capped per tier. Ranking has to happen on
     the SERVER because the cut-off does: the walk visits dictionaries in hash order, so a scan that
     stopped at the first `limit` matches answered whichever classes it reached first, and a term as
     common as `at:` filled its slice with `instVarAt:put:` and friends while `Array>>at:` — the row the
     user wanted — was never sent
     ([#517](https://github.com/GemTalk/Jasper/issues/517)). The client re-ranks what it receives with
     the configured matcher, but it can only order rows it was given. The walk no longer short-circuits
     on a match count (a better-tier hit can be anywhere in the image); the one early exit left is a
     FULL exact tier, where nothing later can displace a row. Cost on a 3.6.2 base image: ~27 ms for
     `at:`, against ~2 ms for the old early exit — and a full walk was already the price of every
     precise term, which never reached the old cutoff at all.
     A term that names ONE method — `Object>>printString`, a pasted GsNMethod print string or a
     debugger frame (`parseMethodReference` in `client/src/methodReference.ts`) — skips the scan and
     `methodMinQueryLength`: `lookupMethodAsync` asks the stone for that class's method, exact case,
     walking up the superclass chain, so `OrderedCollection>>printString` answers the ancestor that
     defines it ([#677](https://github.com/GemTalk/Jasper/issues/677)). The row is `exact`, so it
     leads the list, and Methods runs for such a term even when it is held back from "All" (its
     provider's `runsWhenHeldBack` says so): the hold-back guards against a scan on every keystroke,
     and this is one cheap lookup.
     A term scoped to ONE class — `Object>>add`, `Object class>>`, the text after `>>` partial or
     empty (`parseClassScope`) — also skips the scan and the minimum length: `classSelectorsAsync` lists
     the methods that class defines itself on that side (the Methods pane's rows), for every
     dictionary binding a class of that name, and the client
     matches the part after `>>` in the configured match mode. Inherited methods are left out. A
     full selector's lookup row (above) still leads, and the same method is not listed twice
     ([#377](https://github.com/GemTalk/Jasper/issues/377)).
   - **Explicit-only** categories (`OmniCategory.explicitOnly`) are **excluded from the all-scope
     fan-out** — they run only when the user scopes to them, so heavyweight work never fires on a plain
     search:
     - _Source_ — full method-source substring (`searchMethodSourceAsync`), per-keystroke-when-scoped,
       without blocking VS Code. It runs on the same session queue as the regex search (point 3
       of the regex section): a newer search stops the one before it, and a search typed during a
       user's run waits for the run instead of being refused, with a progress bar across the top of
       the results. Search tells a search the moment it moves on (another scope, a cleared box, a new
       term), so one still waiting is taken back at once, bar and all.
     - _Literals_ — find methods that use a value **as a literal** (not as a message send, not merely
       as source text). Two forms: a **symbol** (`#at:put:`) via `literalSymbolReferencesAsync`, and a
       **string** via `stringLiteralReferencesAsync`. The symbol branch is shape-gated by `isSymbolLiteral`
       so a raw expression is never eval'd against the stone.
     - _Class Categories_ — class-category names; a whole-image scan (`getAllClassCategoriesAsync`) so it
       **lazy-loads on first search**, not on open. (Tab label "Class Categories"; scope id
       `categories`, kept because it is a value in users' `settings.json`. The in-code
       `OMNI_CATEGORIES` array holds _all_ scopes, not just this one — a known name collision left
       as-is rather than renamed, since the scope id is the part that cannot safely move.)
     - _Settings_ — Jasper's own settings, read from the extension manifest, so it needs no stone and
       is cheap. It is explicit-only so settings never crowd a code search, not for its cost. See
       "Settings search" below.

     ⚠️ Being excluded from the all-scope fan-out has a UX cost that has to be paid for explicitly: an
     All-scope search silently returns nothing for a term only those scopes could find, so "no results"
     is indistinguishable from "not in the image". Reproduced with `no such element` — 4 hits under
     Source, 0 under All. So while the All scope is active **and** something is typed, the view shows a
     hint under the field naming the skipped scopes, each one a button that switches to it:
     `Not searched here: Source · Literals · Class Categories — click one to search it` (`updateScopeHint` in
     `omniSearchView.js`). With one scope selected, the same line says instead what the match
     algorithm does in that scope (see "Match algorithm" below). Both stay silent when the field is
     empty (the scope's placeholder speaks then) and **during a references pivot**; the skipped-scopes
     list is also silent when the user has disabled the heavy scopes via the `categories` setting.
     In a pivot the rows are a fixed list of senders already fetched from the stone, not a search, so
     nothing is being skipped;
     clicking a scope name there would only start a fresh search and silently discard the pivot (this
     mirrors the placeholder, which `resultsMessage` already blanks for a pivot). Enter was deliberately
     left alone — it activates the selected row, and making it scope-dependent would trade one surprise
     for another.

4. **Pluggable, savable match algorithm** (the issue asks for this). A pure matcher (`omniMatch.ts`)
   with modes `fuzzy` (subsequence, default) | `substring` | `prefix`, plus case-sensitivity — read
   from settings (`gemstone.omniSearch.matchMode`, `…caseSensitive`). It returns match **ranges**,
   which the webview renders as `<mark>` highlights. `rank.ts` is the shared per-provider helper: match
   every candidate, drop non-matches, sort by the matcher's total order, cap to `maxResultsPerCategory`
   — plus `compareMethodRows`, the method-row order the Methods provider and the engine share.

5. **Trigger.** VS Code cannot bind _double-tap-Shift_ (keybindings are chords, not double-taps), so we
   ship a command `gemstone.search` + a default keybinding **`ctrl+shift+a`** (`cmd+shift+a` on
   macOS), `when: gemstone.hasActiveSession && !terminalFocus` (a Jasper window, not the terminal),
   configurable, plus a palette entry. A single simultaneous chord (not a sequential `ctrl+k` two-step)
   that stays clear of the notebook cell-run gestures (`shift+enter` / `ctrl+enter` / `alt+enter`) — an
   earlier `shift+enter` default shadowed the notebook's run-cell. The double-Shift aspiration
   is a follow-up (would need a fragile keystroke hack).

   Two more ways in start from the editor's selected text, when it is on one line and at most 100
   characters: a GemStone gem
   button in the title bar of VS Code's own Search view (`gemstone.search.fromSearchView`, shown
   even while logged out, when it says a login is needed), and **Search in GemStone** on the
   editor's right-click menu (`gemstone.search.selection`, while logged in). VS Code gives extensions
   no way to read its Search box, so the selection is the only text we can carry over. The text
   travels as the `seed` of the `focusInput` message, which each host holds until its page is `ready`.

6. **Reference Search (Wishlist Task 1).** A result can pivot to "who references it": a **method** row →
   **senders** of its selector, a **class** row → **references to** it (via the shared
   `sendersOf` / `referencesToObject` queries). The pivot sweeps every method environment
   (`0..maxEnvironment`) and dedups by class/selector — matching the `sendersOfSelector` /
   `implementorsOfSelector` commands — so hits in a non-zero environment aren't missed, and each opens
   in the environment it was found in. Two entry points: the per-row **↗ button** and
   **Alt+Enter** on the highlighted row. `references.ts` is the pure glue (no `vscode`, no session).
   The setting **`referencesInPreview`** (default `true`) shows the references as a sticky list in the
   preview pane, leaving the results list in place; set it `false` for the classic pivot that replaces
   the whole list (backed out with ← / Esc).

   The `#refindicator` chip that says you are in that mode — and leaves it when clicked — lives
   **inside the search field**, at its right edge before the ×. It used to sit at the end of the
   toolbar row, where it was a sixth chip among five that all describe what the NEXT search will do;
   it is the only one that describes the mode you are already in, and there it went unnoticed. In the
   field it takes its room from the typing area, so the field visibly narrows while references are
   up, and it sits near the row ↗ that was just clicked. It arrives with a short scale-up
   (`refindicator-pop`, dropped under `prefers-reduced-motion`) because it appears mid-session in a
   bar the eye has already stopped scanning.

6b. **The expanded source marks the SEND, not the characters.** A reference row expands to show its
source, and what is marked in it is where the searched symbol is actually sent. A literal
substring search cannot express that: a keyword selector is never one token in source (`on:do:`
is written `on: Error do: [...]`), a one-keyword selector is a substring of a longer one (`at:`
inside `at:put:`), and any selector is a substring of a longer identifier (`printString` inside
`printStringLimitedTo:`). So `sendRanges` (`omniSearchView.js`) lexes the source as Smalltalk and
groups the keyword tokens at one bracket depth — uninterrupted by a statement end or a cascade —
into one send, marking a run only when it spells the whole selector. Comments, strings, symbols
and literal arrays are single tokens and so never match, and the method's own pattern is skipped
so opening an implementor does not mark its signature as a call to itself. It is a scan, not a
parse: the vendored AST is not available in the webview, and source that will not lex degrades to
fewer marks rather than an error. A term that is neither a selector nor a global name falls back
to the plain substring highlight, which is still right for a free-text Source preview.

**Both ways of looking at references go through it**, which is not one code path. In the sticky
list the marks are laid down by `fillReferenceSource`, using the `highlightTerm` that rides on the
`refPreview` message. The classic pivot has no such message — its preview pane is the ORDINARY
source preview (`showPreview`), which marks the typed query — so the pivot's target travels on the
`results` message as `pivotTarget` and `showPreview` marks the send while a pivot is up. Without
it the pivot marked the typed text, and in a pivot the typed text is the selector spelled as a
selector (`on:do:`), which no source spells that way: the pane highlighted nothing at all, in the
one mode where the whole list is senders. An ordinary search still highlights literally, because
"where does what I typed appear" is a different question with a different right answer.

6a. **A scope belongs to the search, not to a references view.** The pivot is not a search: it
is a fixed list of rows already fetched from the stone, and **every one of them is a method**
(`methodRowsToResults`), so a Classes/Globals/Dictionaries filter has nothing meaningful to do to
them. Picking a scope while pivoted therefore **leaves the pivot** and applies that scope to the
restored search. The rejected alternatives, for the record: _filtering the pivot rows by scope_
(meaningless — one category, so every tab is either a no-op or empties the list) and _making the
tabs inert while pivoted_ (honest, but it hides a control rather than giving it a meaning, and it
lives in the webview rather than the engine). What must never happen again is the original
behaviour: the tab lit up as active while the list was left untouched, so the chrome advertised a
filter that was never applied — and the scope then took effect **invisibly** when the pivot was
dismissed, narrowing a search the user never asked to narrow.
**The pivot names its own exit.** Its only ways out are `Esc` and `←` (the latter only with the
caret at the start of the field), neither of them visible, and clearing the box does _not_ escape —
an empty filter matches every reference row, so clearing widens the list instead. Rather than
overload the clear gesture, the breadcrumb carries the exit: `PIVOT_EXIT_HINT` ("Esc to go back")
travels as its own field, **`OmniViewData.pivotHint`**, beside the plain `pivotTitle` — _not_
concatenated into it. That keeps the wording and the styling a **view** decision: the webview renders
the hint as a quieter aside (`.crumb-hint`) next to the title, and a host whose own chrome already
shows a way out ignores the field instead of having to split a string on its separator. It is
deliberately **not** added to `ReferencePreview.title` — in `referencesInPreview` mode there is no
pivot and `Esc` closes the panel, so the same words there would be false. The hint is only as visible
as the breadcrumb, which needs the _explicit_ `display: block` that `setBreadcrumb` sets — clearing
the inline style falls back to the stylesheet's `display: none` and the whole breadcrumb disappears.

7. **Scope filtering** ("filter buttons on top", per the issue). The webview renders one **labeled tab**
   per enabled category plus an "All" tab; picking one narrows the search to that category and re-runs
   the current term. (The origin QuickPick could only express scope with cramped icon title buttons +
   the title text — the webview tabs are the intended affordance.)

8. **A search belongs to one session, and says so when that changes.** Both hosts hold an engine built
   from ONE session's deps — its providers, its activation and its source preview all close over that
   session — plus a webview full of rows read out of it. Nothing used to react when the user made
   another session active: the docked panel rebuilt its engine only when something else happened to ask
   it to (a reveal, a settings change, the next keystroke), and an open Spotter never rebuilt at all.
   Until then the panel kept answering, and opening rows, out of a session the user had left
   ([#517](https://github.com/GemTalk/Jasper/issues/517)).

   `SessionManager.onDidChangeSelection` now reaches both hosts. Two decisions worth recording:

   - **The webview is wiped, not just the engine.** A settings change keeps the rows on screen,
     because they are still true, and the rebuilt engine runs the same term again so they can still be
     opened. Here they are not: they came from the old session, yet
     they still look live, and activating one would open a document against the session that is now
     current — a wrong answer presented as a right one. So the query, the results, any references pivot
     and the preview all go, and the scope returns to All (where the replacement engine starts).
   - **The wipe is NOT deferred while hidden, though the rebuild still is.** The `visible` gate exists to
     avoid paying for image-wide GCI executes on a background path, and that reasoning still holds for
     re-priming. It does not hold for clearing the screen: a reveal cannot un-show stale rows
     retroactively, so the cheap part happens immediately and only the expensive part waits.

   The Spotter is **re-pointed in place** rather than closed and reopened: it is an editor tab the user
   put there (possibly pinned), and the tab, its pin and its loaded HTML are all session-independent.
   `show()` for a different session takes the same path, which removed its old dispose-and-recreate
   branch. Logging out of the last session is the same event with nothing to bind to: both hosts reset
   instead of leaving the departed session's rows up, and both DROP THE ENGINE as well. The docked panel
   then rebuilds as the settings-only search (see "Settings search"); the Spotter says "Log in to a
   GemStone session to search". (The docked panel is always still there to see this; an UNPINNED
   Spotter has already disposed itself on focus-out by the time you reach the logout, so only a pinned
   one takes this path.) Clearing the screen alone would leave the departed session's primed
   corpora (and an `activate` closed over its GCI handle) one keystroke away: the docked host's
   `ensureEngine` gate already refused to answer without one, and the Spotter now refuses the same way,
   showing the notice instead of searching. A later login rebinds both.

## While a user's run holds the session

Every query Search makes, on any tab, reads the stone the same way (`searchReadsFor` in
`omniSearchCommand.ts`): it waits for a user's run to end, sending nothing meanwhile, with the progress
bar across the top of the results (`#waitbar`); it is taken back the moment Search moves on (the
engine's `OmniCancel.onCancelled`); then it reads without blocking VS Code. That covers the name
searches under All, a pasted `Class>>selector`, a search inside one class, Literals, Class Categories,
the lists loaded when Search opens, folding a compiled class in, and the preview pane. The Source and
regex searches wait the same way, on their own queue (see the regex section). So no tab refuses a
search during a run, and none answers differently from another.

Four edges of that wait:

1. Only the latest preview waits; arrowing to another row takes the earlier one back. An expanded
   reference row's source waits beside it, taking nothing back, and one that comes back empty is
   read again when the row is next expanded. Opening an Assistant Results step doesn't wait to find
   its focus: that view has no bar, so during a run the method opens without it.
2. Search's own Source or regex search holds the session like a run, but isn't one: Search's other
   reads wait for it to finish (or for the stone to let go of one just stopped), with no bar. The
   other way round, the Source or regex search waits until the session is free, Search's own slower
   reads included, since its call gives up on a busy session after half a second; the bar shows once
   such a read has run past half a second, as for any long read.
3. Cancel on a slow read's or search's progress notice ends it with "Search stopped. Press Enter to
   search again." (`STOPPED_NOTICE`), as for a regex search, never an empty list or an error; a
   stopped load reports nothing, and Refresh loads it again.
4. A run that takes the session after a read's wait but before its turn is waited out too, with the
   bar, and moving on still takes the read back. A read only wanting a free session (`ifFree`) never
   waits.

## Settings search ([#754](https://github.com/GemTalk/Jasper/issues/754))

The **Settings** scope finds Jasper's own settings, for the user who knows what a setting does but not
what it is called. It reads `contributes.configuration` from Jasper's manifest, so it never lists
another extension's settings or VS Code's, and needs no stone. The manifest is read once and cached
(`jasperSettings` in `omniSearchCommand.ts`), since it cannot change while Jasper runs.

- **Matching**: an empty box lists every setting (the engine's empty-term rule makes an exception for
  this scope). Otherwise every word of the term must appear, as a plain substring, somewhere in the
  key, the Settings-page title, the description, the choices or their descriptions. The Match Mode
  setting is ignored here, so typing more can only narrow the list. Matches list strictly A–Z by
  key, however well each matched, not by the engine's usual best-match-then-shortest order
  (`compareSettingRows`). Every match is listed at once: the category is `uncapped`, so
  `maxResultsPerCategory` and Load more don't apply to a list of a few dozen.
- **Preview pane**: the Settings-page title and key, the value and where it is set (Default / User /
  Workspace, from `inspect()` with no resource, which is how Jasper reads them too), the default when
  the value differs, the description with the searched words marked, every fixed choice with the
  current one marked, and any deprecation. It travels as its own `settingPreview` message, so the
  method-source preview is untouched. When any Jasper setting changes, both hosts post
  `settingsChanged`, and the page asks again for the details it is showing, if that row is still
  selected.
- **Opening**: Enter or double-click runs `workbench.action.openSettings` with `@id:<key>`, which shows
  exactly that setting. Right-click offers **Copy Setting ID** and **Open in settings.json** (the
  workspace file when the value in effect is set there, the user's otherwise), via the row's
  `data-vscode-context` and `webview/context` menu entries; every other row still suppresses the
  webview's Cut/Copy/Paste menu.
- **Before login**: the docked panel's `when` clause is `gemstone.hasActiveSession ||
gemstone.settingsSearchShown`, and only the Databases gear sets the second key, so the panel never
  appears on its own before a login (a window reload clears the key again). With no session it builds a settings-only engine (`buildLoggedOutContext`, session id `LOGGED_OUT_SESSION_ID`)
  and tells the webview `settingsOnly`, which hides All, the code-only buttons and their key hints. A
  login rebuilds it as an ordinary session engine through the same `onSessionSelectionChanged` path as a
  session switch.
- **The Databases view's gear** (`gemstone.search.settings`) opens the docked panel on the Settings tab,
  logged in or not, with the box cleared so it lists every setting. Picking the Settings tab (click or
  Tab) with an empty box lists them too. It always uses the docked panel, since the Spotter needs a
  session to open.

## Module map (`client/src/omniSearch/`)

| File                                | Responsibility                                                                   | Stone?    | Tested             |
| ----------------------------------- | -------------------------------------------------------------------------------- | --------- | ------------------ |
| `omniTypes.ts`                      | `OmniProvider`, `OmniResult`, `OmniCategory`, config types                       | no        | —                  |
| `omniConfig.ts`                     | read `gemstone.omniSearch.*` → typed `OmniConfig`                                | no        | ✅                 |
| `omniMatch.ts`                      | pure matcher/ranker (modes, score, ranges)                                       | no        | ✅                 |
| `rank.ts`                           | shared provider helpers: match → sort → cap; method-row order                    | no        | ✅ (via providers) |
| `omniActions.ts`                    | dispatch an `OmniAction` to injected handlers (open / reveal)                    | no        | ✅                 |
| `references.ts`                     | pure glue: `OmniResult` → reference/senders query request                        | no        | ✅                 |
| `omniEngine.ts`                     | the search engine: scope, case, load-more/all, count, ref pivot → `OmniViewData` | no        | ✅                 |
| `omniSearchShared.ts`               | shared webview chrome (HTML, tabs, placeholder) + engine-message pump            | no        | ✅                 |
| `omniSearchView.js`                 | webview DOM (tabs, ranked rows, `<mark>` highlights, preview pane)               | no        | ✅ (jsdom)         |
| `omniSearchViewProvider.ts`         | host for `ui: "panel"` — the docked bottom-panel view                            | no        | ✅                 |
| `omniSearchPanel.ts`                | host for `ui: "spotter"` — the editor-tab webview                                | no        | thin               |
| `omniSearchCommand.ts`              | entry: read config, resolve session, wire providers, open the chosen UI          | no        | ✅                 |
| `providers/classesProvider.ts`      | classes (load-once + match)                                                      | preload   | ✅                 |
| `providers/dictionariesProvider.ts` | dictionaries (load-once + match)                                                 | preload   | ✅                 |
| `providers/globalsProvider.ts`      | non-class globals (load-once + match)                                            | preload   | ✅                 |
| `providers/methodsProvider.ts`      | selector search (per-query); direct `Class>>selector` lookup                     | per-query | ✅                 |
| `providers/sourceProvider.ts`       | method-source substring (explicit-only, per-query)                               | per-query | ✅                 |
| `providers/literalsProvider.ts`     | symbol/string literal references (explicit-only)                                 | per-query | ✅                 |
| `providers/categoriesProvider.ts`   | class-category names (explicit-only, lazy-loaded)                                | lazy      | ✅                 |
| `providers/settingsProvider.ts`     | Jasper's settings by name or description (explicit-only, from the manifest)      | none      | ✅                 |

New shared query (if needed) lives under `client/src/queries/` per repo convention.

## Settings (`gemstone.omniSearch.*`)

- `ui`: `panel` (default) | `spotter` — which webview surface the command opens.
- `matchMode`: `fuzzy` | `substring` | `prefix` (default `fuzzy`).
- `caseSensitive`: boolean (default `false`).
- `regex`: boolean (default `false`) — the starting position of the `.*` button; see "Regex search".
- `categories`: which providers are enabled (default: all seven —
  `classes, methods, dictionaries, globals, source, literals, categories`). Settings is not listed: it is
  always on, so a list saved before it existed cannot hide it.
- `maxResultsPerCategory`: number (default `20`) — how many rows are **shown** per scope.
- `maxServerScan`: number (default `200`, clamped 20–20 000) — the most matches a scope's
  **server-side scan** hands back. A different bound from `maxResultsPerCategory`; see
  "Two different limits bound a result set" below.
- `debounceMs`: number (default `120`).
- `methodMinQueryLength`: number (default `2`) — min chars before the Methods provider scans the stone.
  A pasted method reference is one lookup and skips it.
- `referencesInPreview`: boolean (default `true`) — references as a sticky preview list vs a full-list pivot.

## The webview UIs

Both hosts render the same DOM (`omniSearchView.js`, read at runtime and jsdom-tested like the other
`*View.js`) and share their chrome + engine plumbing via `omniSearchShared.ts`:

- labeled scope **tabs**, a **flat relevance-ranked** row list (see below), OUR case-correct
  **highlighting** (`<mark>`), an always-on **case indicator** chip, a **`.*` regex** toggle beside it,
  a **source-preview pane** (fills as the active row moves), a **clear (×)** button, and an elegant footer **count + Load more/all**.
- the search bar's controls are glyphs or one word, so the footer's `?` legend names each of them
  (`searchControls` in `omniSearchShared.ts`) above the panel's symbols. The Symbol Guide leaves
  out anything with a hover, so this list is the panel's own, not a guide area. The row ↗ is outlined
  so it reads as a button, not as part of the row's text (#589).
- `omniSearchViewProvider.ts` (`ui: "panel"`) is a docked tool: no pin, no auto-close, no open-beside.
- `omniSearchPanel.ts` (`ui: "spotter"`) behaves like a dialog: unpinned it closes on focus-out and on
  picking a result; the **📌 pin** keeps it open and switches activation to open-beside.

Behaviour decisions (Eric's review of the first webview cut):

- **Flat, globally relevance-ranked results — no category grouping.** Typing "foo" should surface the
  closest "foo" first regardless of kind, so `buildView` ranks every result together by match score.
  Each row wears a small **category tag** (Class / Method / Global / …) so you still see what it is.
- **Ties break by kind.** An `exact` row (a pasted method reference) leads everything. Below it and the prefix and first-letter-case rules, method rows (Methods / Source /
  Literals) order by **match score first**, then class A→Z, then instance side before class side, then
  selector, then dictionary and environment, by the one method order every list shares
  ([#973](https://github.com/GemTalk/Jasper/issues/973)); everything else orders by the matcher's shorter-then-alphabetical label order. Score leads,
  so for Methods rows — where scores differ — the class/side/selector steps only break a tie beneath
  the match quality. Method rows need their own key because Source and Literals hits match a method
  BODY, so every one of them scores 0 and there is no label match left to rank on; for those the whole
  order IS class/side/selector, and without it they came back in the stone's traversal order
  ([#532](https://github.com/GemTalk/Jasper/issues/532)). One key per kind, never a conditional
  override of the other: a comparator that only reorders SOME pairs is not transitive, and a cyclic
  comparator makes `Array.prototype.sort` return anything it likes. The key (`compareMethodRows`,
  in `rank.ts`) is shared with the Methods provider, which caps its own page with it — a provider
  ordering its own rows differently would drop rows by one key and display the survivors by another.
- **Scroll resets to the top** on a fresh query / clear / scope / case change, but NOT on Load-more.
- **The result cap resets** to the base `maxResultsPerCategory` on a genuine term change (and on clear),
  so a raised "Load all" cap never silently persists into the next search.
- **Activation:** in the Spotter, unpinned Enter opens in the active group and dismisses it; pinned,
  Enter opens beside and Ctrl+Enter opens beside keeping the field focused. Alt+Enter → references.
  An Enter that beats its own results (paste, then Enter — inside the debounce or the stone round
  trip) sends the search at once and opens the top row when results for that term arrive; the host
  echoes the term on every results message so the webview can tell. Typing again, or leaving the
  panel, cancels it.

## Regex search

The `.*` button beside `Aa` searches method source by regular expression. The search runs on the
stone, in the server plugin's regex support (`gs-src/regex/README.md` covers the dialect and how a
search runs), so the button is greyed out, with a tooltip saying to install or update the server
plugin, on a session without it. Availability is read from the session each time
(`OmniEngineDeps.regexAvailable`), so an install takes effect without reopening the search.

1. **Source only.** Turning `.*` on moves to the Source tab and greys out every other tab, and the
   match-algorithm chip, which has no effect on a regex. Turning it off returns to the tab the user
   was on.
2. **On Enter, not as you type.** A pattern with no plain text to pre-filter on reads every method on
   the stone (1–3 s on a base image), and a half-typed pattern is often invalid. So typing only marks
   the rows stale (`regexPending`), and Enter in the field searches. Once the rows answer the pattern
   in the box, Enter opens the active row as usual. `Aa` over a pattern already searched (answered
   or still running) searches again at once, since the user has already asked for that pattern;
   over a pattern not yet searched it only changes the case Enter will use.
3. **One search at a time, stopped on the stone.** Editing the pattern, pressing Enter again, `Aa`, or
   turning `.*` off cancels a running search through that call's own canceller (never `cancelRunOn`,
   which would stop someone else's run). The runner (`regexSearchUsing`, on the session's search queue
   shared with the plain Source search) starts each search only after the one it replaced has let go
   of the session: the stone keeps the session until it has answered the soft break, and a search
   started at once was refused as busy by the search it had just replaced. A search made while a
   user's run holds the session then waits for the run, sending nothing meanwhile.
   Turning `.*` off waits the same way (the runner's `cancel` settles once the session is free)
   before the plain search it runs, which would otherwise be refused as busy too. A search waiting
   for another run's stopped search to let go stops waiting as soon as it is cancelled. Anything
   that only redraws the view (a trailing space, a click on the active Source tab, a commit) leaves
   the search for the pattern in the box running, and its answer still lands. An engine thrown away
   (a settings change, another session, a logout, a closed Spotter) stops its search first, so it
   never keeps the session busy out of sight. After a settings change the rebuilt engine shows the
   same pattern again: an answered search carries its rows over (unless the cap it ran under
   changed), and one still running runs again under the new settings.
4. **What the user is told.** One line above the rows (`OmniViewData.notice`): "Press Enter to
   search.", "Searching…" from Enter until the answer (set by the webview, cleared by a bare
   `busy: false` or an error, and sent by the engine when a redraw finds the search still running), "Search stopped. Press Enter to search again." after Cancel on its
   progress notice, "No methods match.", a refused pattern's reason (as an error), a busy session,
   the methods skipped because they were too long to match, those that could not be searched because of an error on the stone (counted apart, so a fault never reads as "too long"), and the cap on how many
   methods the stone keeps, which also makes the count read `200+ shown` (`moreMatch`). The cap is
   `gemstone.omniSearch.maxServerScan`, the setting that caps the Methods tab's fetch, so one setting
   governs both searches that stop early on the stone. There is no Load more: the cap is the
   server's, and a narrower pattern is the way to see past it.
5. **The matches are shown, not the pattern.** The stone records where each hit's matches are (at
   most 100 per method; `GsRegexSourceSearch>>ranges`), and the result carries them
   (`openMethod.matches`). The preview marks them all, a match across lines as one mark. Opening the
   method selects the first and marks the rest in the editor's find-highlight colours
   (`matchHighlights.ts`); the marks clear on the first edit, which moves the text under them. The
   typed pattern itself is never marked: it is not text to look for. The stone counts characters
   and a JS string counts UTF-16 units, so the matches are converted against the text they land on
   (`matchOffsets.ts`) before the preview or the editor uses them. An empty match (`^`, `x*`) is
   never marked, but an empty first match still places the cursor. Two things replace the editor
   just after the open, losing both: setting the document's language after it is shown (so the open
   sets it first, as the Explorer does), and the Explorer opening the method itself when it follows
   the open to a method it was not showing, under its own form of the URI. `showMatches` applies
   them again to any new editor of the same method (`methodKey`, not the URI) for three seconds.

The rows are ordinary Source rows (`methodRowsToResults`), so opening, the references pivot and the
preview behave as they do for a plain Source search.

## Searching one class's methods from the Explorer

The Explorer's Methods pane has a 🔍 title button (`gemstone.explorer.searchClassMethods`) that
opens GemStone Search seeded with `Object>>` or `Object class>>`, for the class and side the pane
shows ([#377](https://github.com/GemTalk/Jasper/issues/377)). There is no second search: the button
is only a way in, and the class-scoped form of the Methods scope does the work (see _Methods_ above).
The pane's own find box can't take its place, because VS Code gives extensions no access to it.

That box can also hide the row a jump lands on, so opening a method result (without
`preserveFocus`) first runs `gemstone.explorer.closeMethodsFindBox`. That command focuses the
Methods pane and runs `list.closeFind`, which acts on the last-focused list. A `reads:` /
`writes:` / `accesses:` filter that hides the method is cleared as the Explorer follows the open.

## Two different limits bound a result set

The display cap (`maxResultsPerCategory`, raised by Load-more/Load-all) is not the only bound — the
**Methods** scope also has a server-side one. `searchSelectorsAsync` yields at most `limit` rows, and
`methodsProvider` clamps that limit to `maxServerScan` (default 200) however high the display cap goes.
So with the default a broad selector term can never yield more than 200 rows, Load-all included. That
ceiling is a **setting** rather than a constant precisely because the honest answer to "I want more than
200" is "raise the scan, and accept a slower search".

What the ceiling drops is the least relevant tail, not an arbitrary slice: the scan ranks by match tier
before it truncates (decision 3), so the exact and prefix hits survive a cut-off that would once have
discarded them unseen.

The two bounds mean different things to the user, so a provider reports when its OWN ceiling was the
one that bound it (`OmniTruncationSink`, an optional 4th argument to `OmniProvider.search`, carrying
the category and the number it stopped at; providers that scan exhaustively and cap client-side never
report). The engine collects those into `OmniViewData.truncations`:

- **display cap reached** → `hasMore`; more rows are one Load-more away → `N+ shown` + the Load buttons.
- **fetch ceiling reached** → a `truncations` entry; that scope's rows are a floor and raising the cap
  cannot reveal more _of it_ → `N+ shown` **and a visible note beside the count** naming the scope and
  its limit: `⚠ Methods scan capped at 200 — narrow the search for the rest`. The Load buttons are
  **not** hidden — `updateFooter` keys them off `hasMore && !exact` alone, deliberately: they raise the
  display cap for the whole view, which still widens any _other_ in-scope provider that has more to
  show; only the capped scope can't grow, and the note (not a vanished button) is what says so.
- **neither** → `exact`; `shownCount` is the real total → `N results`.

There is a third case, and getting it wrong was a bug worth remembering. The server slice is
`min(maxResultsPerCategory × SERVER_OVERFETCH, maxServerScan)`, so the **over-fetch** can be the
tighter bound — with the cap at 60 and `maxServerScan` at 400 the scan is `min(240, 400)` = 240. Those
results are incomplete, so the count keeps its `+`, but this is NOT a wall: Load-more raises the cap
and genuinely widens the scan (240 → 400). So `OmniTruncation` carries `atCeiling`, and:

- the **`+`** on the count is driven by any truncation;
- the **note** only appears for `atCeiling` entries — warning while "Load more" is right there and
  working would tell the user to narrow their search for no reason;
- the note shows **`ceiling`** (the configured `maxServerScan`), never `scanned`. Reporting `scanned`
  displayed a limit the user never set and made the number climb on every Load-more — Eric saw
  "capped at 240" become "capped at 400".

Footer layout: the note is `flex: 1 1 auto` and is the footer's only slack absorber, so it stays a flex
item at all times and the view toggles **`visibility`**, never `display`. Removing it from the flow
hands the slack to another item and drops one of the footer's `10px` gaps, which slid the Load buttons
sideways whenever the note appeared — and both can be on screen together.

`exact` therefore requires Load-all **and** an empty `truncations`. Deriving it from the cap alone was
the bug behind the truncation notice: at the ceiling the footer printed a bare `200 results` over a
slice that had been cut off, with nothing on screen saying the scan had given up rather than run out.

Because the cap is reported per scope rather than as one boolean, any provider that gains a server
ceiling later is surfaced by the same note with no view changes.

⚠️ **`resultsMessage` (omniSearchShared.ts) lists the view's fields one by one instead of spreading
it**, so a new `OmniViewData` field reaches the engine but never the webview. That is how the
truncation notice first shipped broken — the flag was computed and never forwarded, so the count still
read `200 results`. A test in `omniSearchShared.test.ts` now fails if a field is added without forwarding.

## Controlling what a search costs (#428 items #40 / #41)

Two panel controls let the user decide what a search spends, instead of that being fixed in the code
or reachable only by editing settings.json. Both follow the **`caseSensitive` contract**: a setting
supplies the STARTING value, the in-panel control owns it for the rest of the session, and toggling
never rewrites the user's settings. That matters here — writing a setting fires
`onDidChangeConfiguration`, which drops the cached engine and re-primes the corpus, so a UI toggle
that persisted itself would pay a stone round-trip for a cosmetic change.

- **Preview-pane toggle (◧, `gemstone.omniSearch.previewPane`).** `#body` is a flex row: `#results`
  is `flex: 1 1 55%` and `#preview` `flex: 1 1 45%`. The docked panel is wide but SHORT, so that 45%
  buys a source view only a few lines tall while costing the result labels nearly half their width —
  the host that pays most gets least. Off adds `body.no-preview` (which outranks
  `#preview.has-content` on specificity) and short-circuits `requestPreview()`, so it also stops the
  per-row source fetch as you arrow down. The toggle never reaches the host: hiding a pane has no
  effect on the search. One exception — asking for references while the pane is hidden switches it
  back on, since the references list lives in that pane and the gesture would otherwise do nothing
  visible.
- **All-scope filter (the `Scopes` button, `gemstone.omniSearch.excludeFromAll`).** `providersInScope` already held
  `explicitOnly` categories (Source/Literals/Class Categories) out of the "All" fan-out by design; this
  lets the user put an ordinary category — in practice **Methods**, which queries the stone on every
  keystroke — into that same state. Scoping directly to a category always runs it, so an exclusion
  never makes a scope unreachable. That is precisely what distinguishes it from
  `gemstone.omniSearch.categories`, which removes the provider AND the tab; conflating the two was
  the original defect. The engine owns the set (`setExcludedFromAll` re-runs the term and resets
  the page cap, as `setScope` does) and echoes it on every results message, so the menu always shows
  the user's setting. A provider can still ask to run for a particular term while held back
  (`OmniProvider.runsWhenHeldBack`): Methods does for a pasted method reference, which is one lookup
  rather than the scan the hold-back exists to avoid.

- **Match algorithm (the `Fuzzy`/`Substring`/`Prefix` chip, `gemstone.omniSearch.matchMode`).** The
  algorithm was settings-only, so comparing two of them meant leaving the search, editing
  settings.json and starting over — for a choice whose whole point is that the right answer depends
  on what you are hunting for. The chip shows the current algorithm as its own label and cycles
  on click. The engine owns the live value, exactly as it owns case sensitivity,
  and echoes it on every results message.

  ⚠️ **The chip is global, so a scope that ignores it tells the user something untrue.** Every
  name-based scope takes it through `rankAndLimit`, and Methods applies it to the selector. **Source**
  applies it too, but cannot take the name-oriented meanings literally: its target is a whole method
  body, so `Prefix` means _the match starts at a word boundary_ rather than "the body starts with the
  query", and it is narrowed server-side (`searchMethodSourceAsync`) because the rows carry no source text
  to test on the client and the result cap is server-side. That boundary is a strict `\b` — NOT
  `omniMatch`'s `isWordStart`, which counts a camelCase hump and so would keep `doFooling` as a hit
  for `foo`, the mid-word noise the setting exists to remove. `Fuzzy` over Source is letters-in-order **within one
  identifier** (`ordcol` finds a mention of `OrderedCollection`) rather than across the whole body,
  which would match nearly anything; constrained that way it means what the chip means everywhere
  else, applied to the names the body mentions. It is the one mode that cannot ride on
  `substringSearch:` — a subsequence is not a substring, so the engine scan would never surface the
  methods it must find — so it walks the symbol list itself, measured at ~315ms over a 16.5k-method
  image against ~50ms for the engine scan. Affordable only because Source is `explicitOnly`,
  debounced and gated behind `methodMinQueryLength`. It folds case one character at a time rather
  than lowercasing each method body: a copy of every body in the image, inside one doit, is the
  allocation shape `classOrganizer.ts` records as producing `AlmostOutOfMemoryError` (6022).

  ⚠️ **A term that cannot be an identifier falls back to substring** (`effectiveScanMode`). The
  fuzzy scan advances its needle only across identifier characters and resets at anything else, so
  `printOn:`, `at:put:` or a phrase like `no such element` would match _no method at all_ — silently,
  which reads as "the text is not in the image" rather than "that mode cannot express this". Nor
  does stripping the term rescue it: the source token is broken at the colon too, so `atput` cannot
  span `at:put:`. The per-identifier reading simply does not apply, so those terms run as substring
  and the line under the search box says so.
  **Literals and Settings ignore the chip**: Literals matches the exact `#symbol` or `'string'`, and
  Settings finds each word anywhere in a setting's text. Honouring it in Literals is #471, and it
  wants #479's `exact` mode first so that it does not cost the scope its precision.

  Each category's `matchRule` (`omniTypes.ts`) says what the chip does there, one sentence per
  position, or one sentence in all, for a scope that ignores it. The view shows it in `#scopehint`
  whenever one scope is selected and something is typed, since the chip itself cannot show which
  reading applies; where the rule is one sentence, the chip's tooltip also says it has no effect
  (#589).
  ⚠️ **A live algorithm has to reach `filterPivot` too.** That function read `config.matchMode` — the
  value baked in when the engine was constructed — so switching algorithms did nothing while a
  references list was open. It now reads the engine's live `matchMode`; there is a test pinning it.

## Why the matcher stays hand-rolled (#428 item #44)

`fuzzysort` was weighed against `omniMatch` and **not adopted**. Measured, not assumed: the real
`omniMatch.ts` was compiled out of the worktree and benchmarked against `fuzzysort` 4.0.2 on three
corpora — the repo's own vendored Smalltalk class names (2 063) and selectors (8 230), plus a 20 000
name corpus scaled from those (synthetic, but with authentic name shapes) to stand in for a real
image. The benchmark ran outside the repo so no dependency was added to answer the question.

- **Speed: fuzzysort wins, and it does not matter.** It is 3–24× faster (4.4× overall on 20 000
  names). But `omniMatch`'s absolute worst case there is **16 ms for a single-character query**, and
  3–8 ms for realistic ones — inside one frame, behind a 120 ms debounce. Nobody is waiting on it.
- **Recall is identical.** Both returned exactly the same number of hits for every query on all three
  corpora, so the hand-rolled subsequence matcher is not missing results.
- **Ranking is at least as good, and arguably better.** For `oc`, `omniMatch` gives
  `OCCURRENCE, Once, ONCE, OrderedCollection` where fuzzysort gives
  `OCCURRENCE, SubOnlyCVar, OrderedCollection, Lock` — our word-start and contiguity weights are
  tuned for camelCase identifiers.
- **It would cost two shipped features.** fuzzysort is **fuzzy-only** — no `substring` or `prefix` —
  and has **no case-sensitive option** (it always folds case; `single('OC', 'OrderedCollection')`
  matches). Jasper exposes both as user settings, and the chip above just made the mode switchable
  mid-search. Adopting fuzzysort would mean removing them.
- **Plus a runtime dependency** (17.2 kB minified, no transitive deps — cheap, but not free on a
  supply-chain surface this repo has been deliberately hardening).

Revisit only if the corpus grows by an order of magnitude AND the matcher shows up in a profile.

## Deferred / follow-ups (tracked in issue #428)

- **Recents / empty-state** (IntelliJ shows recent files when the field is empty).
- **Top-hit** promotion.
- Corpus refresh — the remaining gaps. The refresh model itself is built (see §3: compiles and class
  removals fold per class, dictionary changes and commit/abort re-scan), so a class created after the
  UI opened DOES appear now. Still stale until the next commit/abort `resync`: a **global created by
  evaluating code** (nothing announces a new global), a **brand-new class category** when the
  Class Categories scope is already loaded, and anything changed by **another session**. Clearing on
  every workspace execution is deliberately NOT the answer — most doits create nothing searchable, and
  paying a corpus reload plus a `ClassOrganizer` rebuild for all of them gives back exactly what the
  per-session organizer bought. The ⟳ is the answer, and its tooltip now names this case so a stale
  search reads as "press the button", not as "the search is broken".
- Extra providers / scopes: **dedicated Symbols scope**, **method-categories scope**,
  senders/implementors, commands, settings.
- **Double-tap-Shift** trigger.

## Testing

Every pure module is unit-tested: the matcher/ranker (`omniMatch`, via providers `rank`), the engine
(`omniEngine`), config, actions, and references. Query providers test the generated Smalltalk + result
parsing against a mocked `QueryExecutor` (the `methodSearch.test.ts` pattern). The webview DOM
(`omniSearchView.js`) is jsdom-tested. `omniSettings.test.ts` guards the contributed `ui` enum (exactly
`panel` + `spotter`); `keybindings.test.ts` covers the trigger. Live-stone integration tests
(`queries/__tests__/methodSearch.integration.test.ts`) cover the Literals symbol query and the
hierarchy-implementors walk — the two places where the generated Smalltalk compiles and runs but the
engine API underneath it can still mean something other than what the query assumed.
