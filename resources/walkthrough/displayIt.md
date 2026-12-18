# Run your first expression

You need to be logged in first ([Connect to a stone](command:gemstone.openWalkthrough?%22connect%22)). Then, in the workspace you
opened, put the cursor on a line (or select an expression) and use one of these
two-keypress chords: press `Cmd/Ctrl + K`, let go, then the letter.

| Chord | Command | What it does |
|---|---|---|
| `K` then `D` | **Display It** | Runs it and shows the result beside the code (Print It, if you know Smalltalk). |
| `K` then `E` | **Execute It** | Runs it for its effect, without showing a result (Do It). |
| `K` then `I` | **Inspect It** | Runs it and opens the result in the Inspector (next step). |
| `K` then `R` | **Debug It** | Runs it in the debugger, stopped at the first statement. |

All four are also on the editor's right-click menu.

Try it: put the cursor on the `6 * 7` line and Display It. The result appears in
grey after the line, as `⇒ 42`, and the file isn't changed. Press **Enter** to
insert it as text, or **Esc** or **Backspace** to dismiss it. To have Display It
always insert the result, as in a classic Smalltalk, set `gemstone.displayItMode`
to `insert`.

A variable must be declared before you use it: write `| x | x := 3 + 4. x * 2`,
not just `x := 3 + 4`.

If code runs long, a progress notification appears; its **Cancel** stops the run.
If the code ignores that, Jasper offers **Force Stop**. While code runs, the
session does nothing else, so the Explorer and Search wait or say it is busy. For
code that never returns, such as a server loop, use **Run in a New Gem** on the
right-click menu instead.
