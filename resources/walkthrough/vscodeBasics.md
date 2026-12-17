# New to VS Code? Where things show up

Jasper is a VS Code extension, so it shows things in VS Code's own places. Knowing
them saves hunting.

## Around the edges

1. **Activity bar**, the strip of icons on the far left. Jasper adds two:
   **GemStone** (Databases, Logins & Sessions, Breakpoints) and **GemStone
   Explorer** (dictionaries, classes and methods). Click an icon to open its
   **side bar**; click it again to close it.
2. **Editor area**, in the middle, holds workspaces, methods, the Inspector and the
   Debugger as tabs. A tab whose title is in _italics_ is a preview: the next item
   you open replaces it. Drag a tab to the side, or use the split button at the top
   right, to see two side by side.
3. **Panel**, along the bottom: **Terminal**, **Output** (choose **GemStone
   Transcript** in its dropdown to see what code writes to `Transcript`), and the
   **GemStone Search** tab. `Ctrl+J` (`Cmd+J` on macOS) shows or hides it.
4. **Status bar**, the line along the very bottom. Jasper shows your session there,
   its transaction mode (with a `*` while you have uncommitted changes), and
   **GemStone - Start Here** once you connect. Most of these can be clicked.

## Messages and questions

1. **Notifications** pop up at the bottom right ("toasts"). Most disappear after a
   few seconds; the 🔔 bell at the right end of the status bar keeps the ones you
   missed.
2. **Progress** shows as a notification too, often with a **Cancel** button.
3. **Dialogs** in the middle of the window, such as the offer to install server
   support, wait for your answer.
4. **Quick Picks** are the box that drops down from the top of the window with a
   list to type into and choose from: **Find Class…**, **Start Here**, and many
   prompts. `Esc` closes one.

## Finding things

1. **Command Palette**, `Ctrl+Shift+P` (`Cmd+Shift+P` on macOS): type `GemStone`
   to list Jasper's commands, with their shortcuts.
2. **Settings**, `Ctrl+,` (`Cmd+,` on macOS): type `gemstone` to see Jasper's.
   GemStone Search's **Settings** tab finds them too.
3. **Right-click** a row in a view, or code in an editor, for what you can do with
   it. **Hover** over code for more about it.
4. **Chords**: shortcuts written `Ctrl+K D` mean press `Ctrl+K`, let go, then `D`.

For a tour of VS Code itself, see its own walkthroughs under **Help → Open Walkthrough…**.
