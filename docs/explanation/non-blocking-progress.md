# Non-blocking GemStone calls: progress since the hand-off

[Non-blocking GemStone calls](non-blocking-gemstone-calls.md) is the hand-off of this work as it
stood on 2026-11-13. Its text as written is at
[`48f11032`](https://github.com/GemTalk/Jasper/blob/48f1103213c44a5edede4cfc7d15c60bb79df3c2/docs/explanation/non-blocking-gemstone-calls.md);
it is frozen from here on, and what changes is recorded on this page.
Read it first: its design principles, contention categories and verified GCI facts still apply,
except the fact corrected [below](#facts-corrected-since-the-hand-off).
This page records what has moved since; read its "Where it stands" and "Remaining work" together
with the tables below.

## Facts corrected since the hand-off

**N17 is wrong: a call that GemStone refuses can still crash the process.** GemStone takes the session
for a call on another thread before it refuses it. Polling for or reading a non-blocking result in
that instant crashes or fails with error 2203, depending on the GemStone version
([evidence](https://github.com/GemTalk/Jasper/issues/1089#issuecomment-7782335215)). So a worker call
and a non-blocking call must never overlap, not even to be refused. `ActiveSession` refuses the
second one itself, without calling GemStone (#1091). Don't remove that check.

## Facts found since the hand-off

**Before GemStone 3.7.5, a break can put the gem's clock wrong.** A soft break that lands while a
run waits, with a timed wait pending, makes the gem take its next wake-up time as "now" 500 ms
later. If the session is idle by then, every timed wait due by that time ends at once, in any
process: a `Delay` returns early, and a `Semaphore` or socket wait with a timeout fails. It happens
once per break; measured on 3.6.2 to 3.7.4.3, not on 3.7.5 or later. `ActiveSession` puts the clock
right before the next execute, perform, continue or clear-stack call (`settleDelayTimer`, #1102).

## Already non-blocking at the hand-off

Copied from the hand-off's
[Where it stands](non-blocking-gemstone-calls.md#where-it-stands), which also lists the supporting
work on `main`.

| Feature                                                 | PR               |
| ------------------------------------------------------- | ---------------- |
| Search Method Source / Browse Methods Containing…       | #827             |
| Expanding a class row in the Explorer                   | #855             |
| Clicking a class or dictionary in the Explorer          | #864, #877, #908 |
| Opening method, class definition and class comment tabs | #918             |

## Made non-blocking since the hand-off

| Feature                                                                                                          | Category | PR    |
| ---------------------------------------------------------------------------------------------------------------- | -------- | ----- |
| VS Code's Find All References on a selector in a Smalltalk editor                                                | E        | #940  |
| The **Class Hierarchy** command, once a class is picked                                                          | E        | #940  |
| An Inspector's **Print** tab, and the Enhanced Inspector's **Show all…**                                         | D        | #957  |
| Clicking a class in the GemStone Explorer's **Hierarchy** pane                                                   | D        | #1007 |
| The **Globals** tab: Show Globals on a dictionary, and its re-read after an abort                                | E        | #1016 |
| An Inspector's **Edit Value**, revert, **Add…** and **Remove…** (a run refused them until #1166)                 | B (part) | #1023 |
| An Inspector's header, read again after an abort (its tab's rows still block)                                    | E        | #1023 |
| **Show References** and **Show Path to Root** (see below)                                                        | E        | #1077 |
| The Jasper Assistant's class diagram, and a proposal tab's **Class Diagram** button                              | E        | #1113 |
| Loading the class list for a class picker (see below)                                                            | E        | #1125 |
| Finding one class by name in the Explorer (see below)                                                            | E        | #1125 |
| The **Breakpoints** view's read of the gem (see below)                                                           | E        | #1139 |
| Class sync after a commit, an abort or a save: its check for changes and its class fetches                       | G        | #1155 |
| An Inspector's edits wait for a run, with a notice whose Cancel takes them back (see below)                      | B        | #1166 |
| A method's source in the side-by-side lists and their Source view, read on a click (new, so never blocked)       | D        | #1189 |
| The Explorer's re-read of a class's methods after a method save, which a class sync refused                      | E        | #1189 |
| The Explorer's dictionary listing, read again after Refresh, a dictionary command, a class jump or a class edit  | D        | #1180 |
| The auto-commit after an Inspector edit                                                                          | C        | #1166 |
| Explorer clicks in every pane, class-row expands, and Back, Forward and history jumps wait for a run (see below) | D        | #1169 |
| The search for what still uses something the Explorer removes (see below)                                        | E        | #1168 |
| Every GemStone Search tab, its opening loads and preview, and an agent's source search wait for a run            | D        | #1171 |
| The Jasper Assistant's method cards: following a message to a new card, and the methods offered for it           | E        | #1186 |

The **Show References** row covers both Inspectors' menus and the Jasper Assistant: the repository scans, a
reference graph's class click, and the Assistant's own code that finds the object. They are
queued like E, though each scan aborts the session itself.

The class pickers are Find Class with no name, Move Method to Class…, Class Hierarchy, Find Method in
Class and the Grail stub's class prompt. Finding one class by name covers Find Class given a name
(Browse from the debugger, a GemStone Search result; every name is read only for a match by case
alone), an Undo or Redo landing, the Assistant showing a class, a Hierarchy node's definition and
comment, the class commands run on a Hierarchy node, and jumping to a class compiled into another
dictionary. Each lands only if the same session is still selected when the answer comes.
Hover, completion, Go to Definition, document symbols and the MCP tools still load the class list
blocking (GemStone Search no longer does, since issue #824); `classListNonBlockingGuard.test.ts` lists them and fails on any other.

The Explorer's removals (a method, several methods, a class, an instance or class variable) search
for what still uses the item as a quiet queued read, with Cancel on the removal's own notification.
The delete after it still blocks. A confirmed delete waits out Jasper's own queued reads for as long
as they take, with no time limit (`whenSessionFreeOrRefused` in `nbRunner.ts`); only a run refuses
it. Method, class and class-variable removals run one at a time, since each checks and deletes with
blocking calls that another removal's search would refuse. Each takes its class and session at the
click, and its turn starts once Jasper's queued reads end, with no time limit, as the confirmed delete
does. Unlike that delete, nothing is confirmed yet, so while a read holds the session the wait is shown
under a notification with Cancel, which removes nothing.

**A queued read no longer refuses other calls as if a run were going (#1139).** The hand-off's
contention table has E reads wait only for each other, and every other call refused while one runs,
with the "a run is still going" notice and a Stop that finds nothing to stop. Now a call that starts
while a queued read holds the session (Execute It, a notebook cell, a debugger step, a test run, a
search) waits for it, for up to half a second (`READ_WAIT_MS` in `nbRunner.ts`), timed from when it
first finds the read. A read still going after that is long work, such as a repository scan, and
the call is refused with the usual notice and Stop. A blocking call can't wait: one refused by a
queued read says Jasper was still reading and to try again (`READ_BUSY_MESSAGE`), with no Stop,
and still counts as busy, so a view that reads again once the session is free still does. The
Breakpoints view's redraws fire while documents open, which is why moving its read to E needed this.

**Edits wait for a run instead of being refused (#1166).** This builds two of the hand-off's missing
primitives for B. `NbRunOptions.waitForRun` lets a call wait out any run, stopped or not, however
long it takes. `orderedEditNbQueryExecutorUsing` in `browserQueries.ts` puts edits in their own
first-in-first-out queue, apart from the reads' queue so reads aren't held up behind a waiting
edit, and shows a notice whose Cancel takes the edit out of the queue. The Inspector uses it for
its edits, and quietly, with no notice, for a closed panel's release. Since an edit may now run
long after the user looked, each Inspector edit first checks its target is still what the user
saw (a key, a dynamic variable, the element at a position) and is refused if not. The auto-commit
after an edit is C: it runs without blocking, and a run refuses it rather than having it wait,
since waiting would commit the run's changes too. A commit refused for a busy session is no
failure: it is tried again once the session frees (never on a timer), dropped if another commit
lands first, and counts as failed only after three refusals in a row. There is still no operation-spanning lease, so
only edits that are one call each can use this.

**Explorer clicks wait for a run instead of being refused (#831).** A dictionary, class,
Hierarchy-pane or method click, a class-row expand, and Back, Forward or a click in the Actions &
Navigation pane's history, made while a run holds the session (a method search, say) now wait
for it, with that pane's progress bar and no notice, then go ahead. A class-category click reads
nothing from GemStone, so it never waited. Every one waits in `waitForRunToEnd` in
`browserQueries.ts`, built on #1166's `waitForRun`, sending nothing while it waits; a click's
reads then go through the ordinary read queue (`clickNbQueryExecutorUsing`), so reads made
meanwhile wait behind them, and a run that takes the session before their turn is waited out too. Rarely, a Search read or Explorer click that has already waited out one run meets a second one before its turn; it waits that run out too, and the reads queued behind it wait with it, with no busy notice. A method click waits before opening its tab, since VS Code reads the
source through the document provider every method tab shares, and other ways of opening a method
still get the short queued wait. A history jump waits until the session is free, Jasper's own
short reads included, because its first read, of the dictionary names, still blocks. Any newer click, or a click back to
where the panes are, takes back whatever still waits, and a class-list reload does the same for
waiting row expands. Switching sessions, going to another method tab and Clear History take back
a waiting jump too. A stopped run still cleaning up gets the Force Stop notice as before. A jump
refused for a busy session no longer deletes its history entry: `go` answers `'refused'`, and the
pane keeps marking where the panes are until a jump lands.

## Still blocking, though it looks done

The senders and references searches behind these still freeze Jasper. #940 does not change them,
although they could reuse its `sendersOfAsync` and `sweepEnvironmentsAsync`.
Most other GemStone calls still block too; the hand-off's
[Where it stands](non-blocking-gemstone-calls.md#where-it-stands) lists them under "Still blocking".

| Feature                                                                         | Code                                                                              |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| GemStone Search (Omni Search): references to a class, and senders of a selector | `omniSearch/omniSearchCommand.ts`, `resolveReferencesUsing`                       |
| The **Senders of…** command                                                     | `extension.ts`, `gemstone.sendersOf`                                              |
| Senders of a method in the GemStone Explorer                                    | `gemstoneExplorer.ts`                                                             |
| Sender and implementor counts in hover and CodeLens                             | `gemstoneHoverProvider.ts`, `implementorsCache.ts`, `gemstoneCodeLensProvider.ts` |

## Remaining work

The hand-off's "Remaining work" list, by its own numbers. Items not listed have not started.

| Item | Work                                                                                                                 | PR                 |
| ---- | -------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 2    | More E and D features (VS Code's Find All References, Class Hierarchy, the Explorer's Hierarchy pane, class pickers) | #940, #1007, #1125 |

## Open issues fixed since the hand-off

From the hand-off's "Open issues from this work" list.

| Issue | Fix                                                                                                                                                                                                                                                          | PR    |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- |
| #933  | Closing a debugger while another run holds the session clears its process once that run ends                                                                                                                                                                 | #956  |
| #930  | A test refused in a debug run, because an Execute It started between two tests, is skipped rather than reported as an error                                                                                                                                  | #969  |
| #931  | Notebook Run All stops at the first cell the session refuses: busy, logged out, stopped, disconnected, or GemStone aborted it automatically                                                                                                                  | #965  |
| #910  | Senders and implementors CodeLens counts stay filled in with two editors open, and a busy session is not asked again and again for them                                                                                                                      | #1006 |
| #911  | Senders and implementors counts show no number, rather than a false 0, when a lookup fails, and are counted again after methods change                                                                                                                       | #1001 |
| #905  | A class or dictionary click refused while the session is busy is read once, and its highlight moves back once                                                                                                                                                | #1007 |
| #907  | A Hierarchy-pane click made while a class or dictionary click loads waits for it instead of being refused; a method click already did                                                                                                                        | #1007 |
| #812  | The Explorer's Dictionaries pane read during a run says why it is empty, keeps what it showed, and fills in once the run ends                                                                                                                                | #1018 |
| #863  | Class rows' arrows and version tags, and the Hierarchy pane, stay as they were when a run refuses their reload, and are read again once it ends; a Refresh pressed during a run runs again then                                                              | #1018 |
| #841  | GemStone Search loads its classes, globals and dictionaries again once a run that refused them ends, in the bottom panel and the editor tab                                                                                                                  | #1018 |
| #770  | Logging out with unsaved method or class tabs asks about them first, offering Save, Commit & Log Out, and a logout that cannot ask says why and leaves the tabs open                                                                                         | #1029 |
| #932  | Go to Symbol in Workspace, step-point numbers and hovers, and GemStone Search's typed searches no longer pop the busy notice during a run; Search says the session is busy in its results list                                                               | #1078 |
| #842  | The Testing view, the Tonel menu and File In, and the Rowan project section's loaded labels no longer keep a refusal made during a run; each asks again once the run ends                                                                                    | #1098 |
| #806  | A slow call on a session that dies ends with GemStone's own error; a check that never fired is gone                                                                                                                                                          | #1099 |
| #832  | Refactorings, Rowan loads, backup and restore, the installers and the Testing view read back their whole result, with every character intact, and release it                                                                                                 | #1099 |
| #755  | A call stopped on one login never holds up a call on another login, whatever their session ids                                                                                                                                                               | #1100 |
| #839  | A breakpoint change made during a run, Remove All and Enable or Disable All included, reaches the gem once the run ends; the step-point marks show the gem until then, except after Remove All, which says the breakpoints stay in effect until the run ends | #1114 |
| #840  | Both inspectors say a read refused during a run could not be made, with Try again, rather than showing or remembering it as empty                                                                                                                            | #1141 |
| #906  | Clicking a dictionary in the Explorer reads its classes and their row details in one non-blocking round trip instead of four                                                                                                                                 | #1147 |
| #831  | Explorer clicks in every pane, class-row expands, and Back, Forward and history jumps wait for a run, with the pane's progress bar, instead of being refused                                                                                                 | #1169 |
| #826  | A failed run's error, stopped process and the objects the error named are let go once nothing can use them, instead of staying in the session until logout                                                                                                   | #1170 |
| #824  | GemStone Search's Source search and an agent's source search no longer freeze VS Code, and every Search tab waits for a run with a progress bar instead of being refused                                                                                     | #1171 |
