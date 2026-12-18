# Connect to a stone

Jasper talks to a running GemStone/S 64 stone through the GCI client library.

If you ran **Quick Setup**, click **Connect** on its finished message. Missed it? Its
**DataCurator** login is waiting in the **Logins & Sessions** view; click it to
connect.

## A stone you already have

Connecting to a stone on another machine is the usual way to use Jasper, and on
Windows it needs no WSL. Ask whoever runs the stone for:

- its **GemStone version** (for example `3.7.4`),
- the **host** it runs on, its **stone name**, and its **NetLDI** name or port,
- a **GemStone user and password**, and, if their NetLDI asks for it, an account
  on that host.

Then follow these steps, in the order the login editor presents them:

1. Open the **GemStone** view in the Activity Bar (the GemStone icon on the left).
2. In **Logins & Sessions**, click **Add a Login** to open the login editor.
3. Fill in the fields, top to bottom:
   - **GemStone Version** — the version whose GCI client library to use. For one
     marked _(not yet downloaded)_, **Download files** under the dropdown fetches
     just its client libraries, no server install. If a version has none, the
     note under the dropdown says what to do instead.
   - **Gem Host** — the machine the stone runs on (`localhost` for a local stone).
   - **Stone** — the stone's name (e.g. `gs64stone`).
   - **NetLDI (name or port)** — a NetLDI service name (e.g. `gs64ldi`) or a port
     number (e.g. `50377`); a port is often easiest for a remote stone.
   - **GemStone User** / **GemStone Password** — your GemStone credentials (e.g.
     `DataCurator`). Leave the password blank to be prompted on each login.
   - **Host User** / **Host Password** — *optional.* The OS account on the Gem's
     host machine, required only when the remote NetLDI requires host
     authentication. Leave blank for a local stone or a guest-mode NetLDI.
   - **Keep saved passwords in the OS keychain** — leave it checked to keep the
     passwords you fill in out of your VS Code `settings.json`.
4. Click **Save**.
5. Back in **Logins & Sessions**, click the saved login (the plug) to connect.

The first time you connect with a version, Jasper says it needs a few files for
it and offers **Download**: the client libraries for that version, not the server
(about 30 MB on Windows). After that, logins with that version connect straight
away.

## What your first connect asks

1. **Client libraries.** The first time you use a version, Jasper offers to
   **Download** its client files (above).
2. **Recommended server support.** When you connect to a stone without it, Jasper
   asks **Install recommended GemStone support on "_stone_"?** It names only what
   that stone is missing, out of the Enhanced Inspector (GemStone 3.7.5 or later),
   the refactoring engine and regex support. Adding it needs a SystemUser login:
   Jasper tries SystemUser's default password itself, and asks you for the
   password only if that one fails.
   1. **Install** adds it now. **Not Now** asks again at your next connect.
   2. **Always** and **Never** remember your answer for every stone without it.
   3. [Install recommended server support](command:gemstone.openWalkthrough?%22serverSupport%22),
      later in this walkthrough, says more.

## Connected

While connecting, a "Connecting to…" notification appears. On success it reports
**Connected**, the session appears under its login row, and the status bar (bottom
right) shows the active session. If the connection fails, the status bar turns red
— click it to see why.

Once connected, the editor commands (Display It, Execute It, Inspect It) become
available in any GemStone Smalltalk document — a workspace, a `.gst` file, or a
method editor.
