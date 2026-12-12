# Non-blocking GemStone calls: progress since the hand-off

[Non-blocking GemStone calls](non-blocking-gemstone-calls.md) is the hand-off of this work as it
stood on 2026-11-13, kept as written at
[`48f11032`](https://github.com/GemTalk/Jasper/blob/48f1103213c44a5edede4cfc7d15c60bb79df3c2/docs/explanation/non-blocking-gemstone-calls.md).
Read it first: its design principles, contention categories and verified GCI facts still apply.
This page records what has moved since; read its "Where it stands" and "Remaining work" together
with the tables below.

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

| Feature                                                                                                                                                                                                                                  | Category | PR    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----- |
| VS Code's Find All References on a selector in a Smalltalk editor                                                                                                                                                                        | E        | #940  |
| The **Class Hierarchy** command, once a class is picked                                                                                                                                                                                  | E        | #940  |
| An Inspector's **Print** tab, and the Enhanced Inspector's **Show all…**                                                                                                                                                                 | D        | #957  |
| Clicking a class in the GemStone Explorer's **Hierarchy** pane                                                                                                                                                                           | D        | #1007 |
| The **Globals** tab: Show Globals on a dictionary, and its re-read after an abort                                                                                                                                                        | E        | #1016 |
| An Inspector's **Edit Value**, revert, **Add…** and **Remove…** (a run still refuses them)                                                                                                                                               | B (part) | #1023 |
| An Inspector's header, read again after an abort (its tab's rows still block)                                                                                                                                                            | E        | #1023 |
| The repository scans behind **Show References** and **Show Path to Root** (the Inspectors' menus and the Jasper Assistant), and opening a class's referrers from the reference graph. Queued like E, though each scan aborts the session | E        | #1033 |

## Still blocking, though it looks done

The senders and references searches behind these still freeze Jasper. #940 does not change them,
although they could reuse its `sendersOfAsync` and `sweepEnvironmentsAsync`.
Most other GemStone calls still block too; the hand-off's
[Where it stands](non-blocking-gemstone-calls.md#where-it-stands) lists them under "Still blocking".

| Feature                                                                         | Code                                                        |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| GemStone Search (Omni Search): references to a class, and senders of a selector | `omniSearch/omniSearchCommand.ts`, `resolveReferencesUsing` |
| The **Senders of…** command                                                     | `extension.ts`, `gemstone.sendersOf`                        |
| Senders of a method in the GemStone Explorer                                    | `gemstoneExplorer.ts`                                       |
| Sender and implementor counts in hover and CodeLens                             | `gemstoneHoverProvider.ts`, `gemstoneCodeLensProvider.ts`   |

## Remaining work

The hand-off's "Remaining work" list, by its own numbers. Items not listed have not started.

| Item | Work                                                                                                  | PR          |
| ---- | ----------------------------------------------------------------------------------------------------- | ----------- |
| 2    | More E and D features (VS Code's Find All References, Class Hierarchy, the Explorer's Hierarchy pane) | #940, #1007 |

## Open issues fixed since the hand-off

From the hand-off's "Open issues from this work" list.

| Issue | Fix                                                                                                                                                                                             | PR    |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| #933  | Closing a debugger while another run holds the session clears its process once that run ends                                                                                                    | #956  |
| #930  | A test refused in a debug run, because an Execute It started between two tests, is skipped rather than reported as an error                                                                     | #969  |
| #931  | Notebook Run All stops at the first cell the session refuses: busy, logged out, stopped, disconnected, or GemStone aborted it automatically                                                     | #965  |
| #910  | Senders and implementors CodeLens counts stay filled in with two editors open, and a busy session is not asked again and again for them                                                         | #1006 |
| #911  | Senders and implementors counts show no number, rather than a false 0, when a lookup fails, and are counted again after methods change                                                          | #1001 |
| #905  | A class or dictionary click refused while the session is busy is read once, and its highlight moves back once                                                                                   | #1007 |
| #907  | A Hierarchy-pane click made while a class or dictionary click loads waits for it instead of being refused; a method click already did                                                           | #1007 |
| #812  | The Explorer's Dictionaries pane read during a run says why it is empty, keeps what it showed, and fills in once the run ends                                                                   | #1018 |
| #863  | Class rows' arrows and version tags, and the Hierarchy pane, stay as they were when a run refuses their reload, and are read again once it ends; a Refresh pressed during a run runs again then | #1018 |
| #841  | GemStone Search loads its classes, globals and dictionaries again once a run that refused them ends, in the bottom panel and the editor tab                                                     | #1018 |
| #770  | Logging out with unsaved method or class tabs asks about them first, offering Save, Commit & Log Out, and a logout that cannot ask says why and leaves the tabs open                            | #1029 |
