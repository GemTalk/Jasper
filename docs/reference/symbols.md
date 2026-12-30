<!-- Generated from client/src/symbolGuide/symbolGuide.ts by `npm run generate:symbol-guide`. Edit that file, not this one. -->

# What Jasper's symbols mean

Jasper marks things with small symbols, colours and text styles. These are the ones that are Jasper's own, view by view.

Not listed: symbols whose hover already says what they mean, such as the buttons in a title bar or on a row. Hover one to find out.

[Assistant](#assistant) · [Breakpoints](#breakpoints) · [Configuration](#configuration) · [Databases](#databases) · [Debugger](#debugger) · [Editor](#editor) · [Enhanced Inspector](#enhanced-inspector) · [GemStone Explorer](#explorer) · [GemStone Search](#search) · [In many panels](#common) · [Inspector](#inspector) · [Logins & Sessions](#logins-sessions) · [Method and class history](#history) · [Objects](#objects) · [Refactoring panels](#refactoring) · [Status bar](#status-bar) · [Testing](#testing)

<a id="assistant"></a>

## Assistant

| You see | It means |
|---|---|
| `…` on a tool card | The tool is running. |
| `✓` on a tool card | The tool finished. |
| `✗` on a tool card | The tool failed. |
| `🔎` | A result the assistant found, such as a list of classes or methods. |

<a id="breakpoints"></a>

## Breakpoints

| You see | It means |
|---|---|
| `terminal` icon on a breakpoint | A breakpoint in executed code (a workspace or Display It), not in a method. |
| no icon on a breakpoint | A plain breakpoint, or one that waits for a trigger. |
| `@3` after a breakpoint, or at the end of a line that has more than one | The step point: which send or assignment in the method, counted from 1. |

<a id="configuration"></a>

## Configuration

| You see | It means |
|---|---|
| `''` as a value | The empty string. |

<a id="databases"></a>

## Databases

| You see | It means |
|---|---|
| green `circle-filled` icon `Running` on a stone or NetLDI | The stone or NetLDI is running and can be reached. |
| grey `circle-outline` icon `Stopped` on a stone or NetLDI | The stone or NetLDI is stopped. |
| orange `warning` icon, or `⚠` with words that say what | Something needs attention: a server that is not responding, or a change to read before applying. The words say what. |
| `⧗` on a session | The session holds back commit records: the stone cannot free old data until it commits or aborts. |
| shaded `gs64stone` a database row, listed first | The database the selected session is connected to. |
| `—` as a value | Not known, or there is no value. |

<a id="debugger"></a>

## Debugger

| You see | It means |
|---|---|
| purple border and tint `Debugger` round the Debugger, and on its source | A live, suspended process, not a document. The tinted editor belongs to the debugger. |
| `[] in Account>>#deposit:` a frame | A block, named by the method it is in. |
| `Account (Object)>>#printOn:` a frame | An inherited method: the class of the receiver, then the class that defines it. |
| `<frame 4>` a frame | A frame whose method could not be read. |
| dim `@3 line 7` after a frame | The step point and line where the frame is stopped. |
| dim `2` before a frame | The frame level; 1 is the top. |
| gold `✦` a frame, and above the stack | A frame the Jasper Assistant pointed out, with its note. It is the Assistant's opinion, and can be wrong: Clear, above the stack, takes every mark away; right-click a frame to dismiss one. |
| `.t1` a variable | A temporary with no name. |
| italic `self` a variable | The receiver. It cannot be changed here. |
| dim `154369` at the end of a variable | The object's OOP. |
| outlined `Ctrl+K` round the evaluate box | Ctrl+K (Cmd+K) was pressed; type D, E or I to finish. |
| `✓` | Done, or included (as in a list of search scopes). On a button, the click was sent. |

<a id="editor"></a>

## Editor

| You see | It means |
|---|---|
| dimmed `3 + 4` the code being run | That code is running. |
| blue italic `⇒ 7` after the code | The Display It result. It is shown over the editor and is not part of the file. Hover it to copy it; Enter inserts it. |
| `⏎` inside a Display It result | A line break in the result, shown on one line. |
| blue italic `7` in the file | Text Display It just inserted. The styling goes at your next edit. |
| find-match colour `balance` in a method | The match that opened it from GemStone Search, or each use of the variable the Explorer is filtered by. |
| yellow highlight on a tinted line `items add: each` in a method | Code the Jasper Assistant pointed out, outlined on a tinted line with a bar at its left. Hover it for why; Next and Previous, above the method and in the title bar, step through them. Editing the method takes them away. |
| gold `✦` on an editor tab | The method has code the Jasper Assistant highlighted. The line above the method says what the highlights show. |
| italic `adds straight to the collection` at the end of a line | The Jasper Assistant's note on the code highlighted in that line; hover the code for all of it. |
| `⁄` in a tab title | Stands for `/` in a selector such as `//`, which a tab title cannot hold. |
| italic `UserGlobals` in a class hover | The dictionary the class is in. |

<a id="enhanced-inspector"></a>

## Enhanced Inspector

| You see | It means |
|---|---|
| `[]` in an icon column | A collection. |
| `{}` in an icon column | A dictionary or a set. |
| `##` in an icon column | A number or other magnitude. |
| `""` in an icon column | A string. |
| `#·` in an icon column | A symbol. |
| `$·` in an icon column | A character. |
| `⊙` in an icon column | A boolean. |
| `∅` in an icon column | nil. |
| `Ⓒ` in an icon column | A class. |
| `→` in an icon column | A method. |
| `◷` in an icon column | A date. |
| `⚠` in an icon column | An error or exception. |
| `●` in an icon column | Any other object. |
| `·` in an icon column | A kind of object Jasper has no icon for. |
| `▸ [1..100]` a row | A range of elements, opened on demand. |
| `–` where a twisty would be | The row has nothing inside it. |
| `…` where a twisty would be | Loading. |
| small coloured square before a method | Which side the method is on: instance or class. |

<a id="explorer"></a>

## GemStone Explorer

| You see | It means |
|---|---|
| `r` after a method | Shown while the Methods pane is filtered by an instance variable: the method reads it. |
| `w` after a method | The method writes the filtered instance variable. |
| `rw` after a method | The method reads and writes the filtered instance variable. |
| `** SESSION METHODS **` a method category | The methods compiled as session methods in this session only. |
| `arrow-small-up` icon in the Hierarchy pane | A superclass of the selected class. |
| `arrow-small-down` icon in the Hierarchy pane | A direct subclass of the selected class. |
| `Point instance ▸ accessing` between names | A path: class, side, then category, or a menu, then an item in it. |

<a id="search"></a>

## GemStone Search

| You see | It means |
|---|---|
| `⌛` on a tab | A slow search that scans the whole image. |
| `200+ shown` in the footer | At least this many match; there may be more than are shown. |
| search box with a light band across it the search box | A search is running. |
| yellow block `total := total + each amount.` in the preview of a step on an Assistant's trail of methods | The lines this step is about. |
| `↩` in a key hint | The Return (Enter) key, on a Mac. |

<a id="common"></a>

## In many panels

| You see | It means |
|---|---|
| `▸` | A collapsed section or row. Click to open it. |
| `▾` | An expanded section or row. Click to close it. |
| `▲` after a column name | Sorted by this column, A to Z. |
| `▼` after a column name | Sorted by this column, Z to A. |
| `✓` | Done, or included (as in a list of search scopes). On a button, the click was sent. |
| `· env 1` after a method | The method is in environment N, not the default environment 0. |
| `◀` in a class hierarchy list | The class you started from. |

<a id="inspector"></a>

## Inspector

| You see | It means |
|---|---|
| coloured `42` a value | You changed this value, or added this row, in this session. |
| `≡` after Name | In the order the class declares its variables. |
| `—` as a value | Not known, or there is no value. |

<a id="logins-sessions"></a>

## Logins & Sessions

| You see | It means |
|---|---|
| `loading` icon on a login | Connecting. This can include starting the stone. |
| `debug-start` icon on a session | The selected session: the one the editors, Explorer and status bar work with. |
| `plug` icon on a session | A session that is not the selected one. |

<a id="history"></a>

## Method and class history

| You see | It means |
|---|---|
| bold `+` in a version, or a diff | A method added in that version, or a line added. |
| bold `−` in a version, or a diff | A method removed in that version, a line removed, or only on disk. |
| bold `~` in a version | A method modified in that version. |
| dim `[3]` before a version | The version's place in the history. |
| dim `[—]` before a version | This version is not in the history. |

<a id="objects"></a>

## Objects

| You see | It means |
|---|---|
| orange `symbol-class` icon in the Explorer, GemStone Search and autocomplete | A class. |
| `symbol-namespace` icon in the Explorer, GemStone Search and autocomplete | A symbol dictionary, such as `UserGlobals`. |
| blue `symbol-variable` icon in GemStone Search and autocomplete | A global that is not a class, such as `Transcript`. |
| purple `symbol-method` icon in the Explorer, GemStone Search and autocomplete | A method. |
| orange `symbol-method` icon in the Explorer | A class-side method, such as `new`. |
| `│` in the Explorer, under a method expanded in Methods Side by Side | A line of the method's source. |
| blue `symbol-field` icon in the Explorer and autocomplete | An instance variable. |
| `symbol-constant` icon in the Explorer | A class variable. |

<a id="refactoring"></a>

## Refactoring panels

| You see | It means |
|---|---|
| `Account (UserGlobals)` a class name | The dictionary the class is in, shown when two classes share the name. |
| dim pill `accessing` in a card header | The method's category, or on some panels the kind of change. |
| orange `warning` icon, or `⚠` with words that say what | Something needs attention: a server that is not responding, or a change to read before applying. The words say what. |
| `⛔` | The refactoring can't be applied. The text says why. |
| `+` | Also added by this change, such as accessor methods. |
| `ℹ` in a grey box | Information about this change. |
| `↩` | The undo is done by the opposite refactoring (such as renaming back), not by restoring. |
| `✗ Apply failed` | The refactoring could not be applied. |
| `✓ Transaction aborted` | The failed change was rolled back. |

<a id="status-bar"></a>

## Status bar

| You see | It means |
|---|---|
| `circle-filled` icon before the transaction mode | The selected session is in a transaction: a commit would save its changes. |
| `circle-outline` icon before the transaction mode | The selected session is not in a transaction: there is nothing a commit could save. |
| `question` icon before the transaction mode | Jasper could not read the transaction mode or state. |
| blue `loading` icon `Full logical backup…` | Something is running: code, or a backup or restore. |
| green `check` icon `Full logical backup written` | The backup or restore finished. It disappears after a few seconds. |
| red `Restore failed` | The restore failed. |

<a id="testing"></a>

## Testing

| You see | It means |
|---|---|
| `AccountTest {UserGlobals}` a test class | The dictionary the class is in, shown when two classes share the name. |
| `(12)` after a test class | The number of tests in the class. |
| `(?)` after a test class | The stone did not say how many tests the class has. |
