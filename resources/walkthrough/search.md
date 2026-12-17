# Find code: GemStone Search

**GemStone Search**, `Cmd/Ctrl + Shift + A`, is Jasper's most powerful way to find
code. It is one box that searches classes, methods, dictionaries and globals at
once. Start typing; the closest matches come first, each tagged with what it is
(Class, Method, Global…). Pick one to open it.

It's the fastest way to answer "where is this?" when you don't yet know which
dictionary or class something lives in.

More it can do:

- **Search inside method source**, or for methods that use a literal such as
  `#at:put:`: pick the **Source** or **Literals** tab above the results. These read
  every method, so they run only from their tab. The `.*` button searches by
  regular expression.
- **Find what uses something**: highlight a class in the results and press
  **Alt+Enter** for the methods that name it; on a method, Alt+Enter lists its
  senders.
- **Paste a method reference**: `Object>>printString`, or a line copied with the
  debugger's **Copy Stack**, then **Enter**, opens that method.
- **Search one class's methods**: type `Object>>` and the start of a selector, or
  click 🔍 on the Explorer's **Methods** pane to fill in the class you're on.
- **Find a Jasper setting**: the **Settings** tab searches Jasper's own settings,
  even before you log in.

You can also keep it open as the **GemStone Search** view, a tab in the bottom
panel beside Terminal, with your results and a source preview.

## Browsing: the GemStone Explorer

To read around what you found, use the **GemStone Explorer**, with its own icon in
the activity bar (the far-left strip). It is a stack of panes: **Actions &
Navigation** (buttons for Back and Forward, Commit, Abort, Undo Last Change, File In
and Open Workspace), **Dictionaries**, **Class Categories**, **Classes**,
**Hierarchy** and **Methods**.

1. Pick a class and its methods appear in the **Methods** pane.
2. A single click on a method shows it in one reusable tab (its title in italics);
   the next click replaces it. Double-click to keep it open in a tab of its own.
3. **Go Back** and **Go Forward** retrace your steps (`Ctrl+Alt+-` and
   `Ctrl+Shift+-`; on macOS `Ctrl+-` and `Ctrl+Shift+-`).

Saving a method compiles it into your session; commit to keep it. A class you
create by running code shows in the Explorer after **Refresh GemStone Explorer**,
in Actions & Navigation.
