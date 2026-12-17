# Smalltalk Formatter Settings

Fine-tune the Smalltalk formatter under `gemstoneSmalltalk.formatter.*` in your VS Code settings. Every option also shows up in the VS Code Settings UI with a live description; this page is the reference if you'd rather see them all in one place.

| Setting | Default | Description |
|---------|---------|-------------|
| `spacesInsideParens` | false | `( x )` vs `(x)` |
| `spacesInsideBrackets` | false | `[ x ]` vs `[x]` |
| `spacesInsideBraces` | false | `{ x }` vs `{x}` |
| `spacesAroundAssignment` | true | `x := y` vs `x:=y` |
| `spacesAroundBinarySelectors` | true | `a + b` vs `a+b` |
| `spaceAfterCaret` | false | `^ x` vs `^x` |
| `blankLineAfterMethodPattern` | true | Blank line between pattern and body |
| `maxLineLength` | 0 | Line wrapping (0 = off) |
| `continuationIndent` | 2 | Indent for continuation lines |
| `multiKeywordThreshold` | 2 | Keywords before splitting across lines |
| `removeUnnecessaryParens` | true | Remove parens based on Smalltalk precedence |

## Where the formatter runs

**Format Document** works on Topaz files and on the method editors the GemStone Explorer opens — including new-method editors. Run it from the editor's context menu, the Command Palette, or its key: `Shift+Alt+F` on Windows, `Ctrl+Shift+I` on Linux, `Shift+Option+F` on macOS. In an Extension Development Host (F5 from a Jasper checkout), `Ctrl+Shift+I` opens the Developer Tools instead, so use the menu or the palette there. It reformats the whole method: pattern, temporaries and body.

## It never loses anything

Format Document changes only layout. Comments stay where you put them: under the selector, before or after a statement, at the end of a statement's line, and inside blocks. Literals are written exactly as you wrote them.

Before it replaces a method, it compares the formatted text with the original: the same comments in the same order, and the same code apart from spacing, line breaks, parentheses precedence doesn't need, and the period after a last statement. If they differ, it leaves that method exactly as it was and says so, naming the method and the reason:

| Reason | What it means |
|--------|---------------|
| comment inside an expression | A comment sits inside a statement, for example between a keyword's argument and the next keyword. The formatter can't place those yet. |
| syntax error | The method doesn't parse, for example a period is missing between two statements, so formatting it could lose what the parser didn't understand. |
| its code would change | Formatting would have changed the code. Usually this is something the formatter can't handle yet, such as a pragma after the temporaries; if it isn't, please report the method. |

The other methods in the file are still formatted. The notification names up to three methods; the **GemStone Smalltalk Language Server** output channel lists them all. With format-on-save, the same warning isn't repeated on every save. Formatting a formatted method again leaves it unchanged.

Class **definition** and class **comment** editors are deliberately left alone. A comment is prose, not code, so running it through the Smalltalk parser would break each sentence onto its own line and drop the paragraph breaks; a definition would come back reflowed with a trailing `.`.

Neither leaves you guessing. A comment editor is not offered a formatter at all, so VS Code answers the command itself — "There is no formatter for 'gemstone-class-comment' files installed." A definition editor shares its language with documents that *do* format, so the command is offered and Jasper declines it by hand, with "Format Document is not available for class definitions." The definition exclusion is temporary, pending a check of the `redefineClass` round trip; the message goes when the exclusion does.

**Format Selection** (`Ctrl+K Ctrl+F`) is not offered — on a method editor the only useful range is the whole method, which Format Document already covers.
