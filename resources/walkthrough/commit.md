# Keep your changes: Commit

GemStone is a shared, transactional database. Everything you change (a method you
save, a class you edit, an object you modify in a workspace) stays private to your
session until you **commit**. Other sessions don't see it, and if you log out
without committing, it is gone.

- **Commit** keeps your changes and makes them visible to everyone.
- **Abort** throws away everything since your last commit, and brings your view up
  to date with what others have committed.

Both are on your session's row in **Logins & Sessions**, at the top of the
**GemStone Explorer**, and in the Command Palette. Logging out with changes still
uncommitted offers to commit them first.

## Know where you stand

The status bar shows your session's transaction mode. A **`*`** after it means
there are uncommitted changes, as on an unsaved file. Click it to change the mode.

## Prefer every change kept at once?

Turn on **auto-commit** for the session (the button on its row in Logins &
Sessions). Each change is then committed as soon as it is made. Abort can no longer
take a change back after that, but **Undo Last Change** (`Cmd/Ctrl + K` then `U`)
still can. To start every new session with it on, set
`gemstone.autoCommit.enableForNewSessions`.

## When a commit is refused

If another session committed a change to the same object first, GemStone refuses
your commit. Jasper says so and offers **Show Conflicts** and **Inspect…**, so you
can see what collided before you abort and try again.
