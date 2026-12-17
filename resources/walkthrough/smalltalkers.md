# Coming from another Smalltalk, or from Jade or topaz?

New to VS Code too? Read [New to VS Code? Where things show up](command:gemstone.openWalkthrough?%22vscodeBasics%22)
first. Most of what you reach for has a home in Jasper. Chords are two keypresses:
`Cmd/Ctrl + K`, let go, then the letter. Each needs a session logged in.

## Running and inspecting

| You know | In Jasper |
|---|---|
| Do It | **Execute It**, `K` `E` |
| Print It | **Display It**, `K` `D` (shown beside the code; set `gemstone.displayItMode` to `insert` for the classic behaviour) |
| Inspect It | **Inspect It**, `K` `I` |
| Debug It | **Debug It**, `K` `R` |
| Transcript | **View → Output → GemStone Transcript** (opens by itself when code writes to it) |
| A long job in the background | **Run in a New Gem**, on the editor's right-click menu |

## Finding code

| You know | In Jasper |
|---|---|
| Implementors | **F12** (Go to Definition) on a selector, or right-click → **Implementors Of…** |
| Senders | **Shift+F12** (Find All References) on a selector, or right-click → **Senders Of…** |
| References to a class | GemStone Search (`Cmd/Ctrl+Shift+A`), then **Alt+Enter** on the class |
| Overrides up and down the hierarchy | right-click a method in the Explorer → **Superclass Implementors** (▲) / **Subclass Overrides** (▼) |
| Browse a class | GemStone Search (`Cmd/Ctrl+Shift+A`): type its name, pick it |
| A method of a class | **Find Method in Class…**, `K` `M` |
| Hover a selector | shows how many senders and implementors it has, as links |

## Changing code

| You know | In Jasper |
|---|---|
| Accept | **Save** (`Cmd/Ctrl+S`) compiles into your session; **Commit** keeps it |
| Versions | right-click → **Method History…**; for a class, **Class History…** on its Explorer row (needs the server support). Both show a diff and Restore |
| Undo a change to the image | **Undo Last Change…**, `K` `U` (the editor's own Undo doesn't reach the stone) |
| Refactorings | the editor's **Refactor…** menu (`Ctrl+Shift+R`) in a method, and the Explorer's right-click menus; they need the server support from a later step |
| File In | **File In to GemStone**: right-click a `.gs`, `.tpz` or `.st` file. A file-in doesn't commit |
| File Out | right-click a dictionary, category, class or method in the Explorer → **File Out…** (`.gs`; a class can also be Tonel `.st` on a 3.7.5+ Rowan 3 stone) |

## Debugging and tests

| You know | In Jasper |
|---|---|
| `self halt` | works; the error dialog's **Debug** button opens the GemStone Debugger |
| Breakpoints | **Shift+F9** in a method editor, or click the gutter; **Edit Breakpoint Condition at Cursor** on the right-click menu |
| Restart, step, edit and continue | buttons on the Debugger's toolbar; save the selected frame's method to change it in place |
| SUnit | VS Code's **Testing** view (the beaker), or ▷ on a test class or method in the Explorer |

## The GemStone side

| You know | In Jasper |
|---|---|
| `System commitTransaction` / `abortTransaction` | **Commit** / **Abort** on your session's row, or at the top of the Explorer |
| Transaction modes | click the mode in the status bar |
| Several sessions at once | set `gemstone.sessionMode` to `multiple` (beta); one at a time is the default |
| `System stopSession:` on a stuck session | for a database on this machine: **Manage Databases & Versions**, its sessions, **Stop Session** |
| topaz | **Open Terminal** on a database's row sets up the GemStone environment for it |

Not there yet: Metacello and Monticello loading, and a profiler.
