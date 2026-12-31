# Jasper — A Visual Studio Code Extension for a GemStone Smalltalk IDE

A full-featured GemStone/S 64 Bit development environment for Visual Studio Code. Write, browse, debug, and test GemStone Smalltalk code — and manage your GemStone infrastructure — all from a single editor.

Install from either marketplace:

- **VS Code Marketplace:** https://marketplace.visualstudio.com/items?itemName=GemTalkSystems.gemstone-ide
- **Open VSX** (VSCodium, Gitpod, code-server, etc.): https://open-vsx.org/extension/gemtalksystems/gemstone-ide

Jasper is built and tested on Microsoft's VS Code. It is published to Open VSX so that VS Code forks (Cursor, Windsurf and others) can install it, but forks are not tested, and fork-specific problems are fixed on a best-effort basis.

Jasper works on **macOS**, **Linux**, and **Windows**:

| Platform           | Server management | Client IDE (connect to remote GemStone) |
| ------------------ | ----------------- | --------------------------------------- |
| macOS              | Yes               | Yes                                     |
| Linux              | Yes               | Yes                                     |
| Windows (with WSL) | Yes (via WSL)     | Yes                                     |
| Windows (no WSL)   | No                | Yes                                     |

## Getting Started

### Connecting to an existing GemStone server (any platform)

If you already have a GemStone server running on another machine (or locally), you only need a login configuration and a few files for its GemStone version. No server install, and no WSL on Windows.

1. Install the extension from the VS Code Marketplace or Open VSX (links above).
2. Open the **GemStone** sidebar (gem icon in the activity bar).
3. In **Logins & Sessions**, click **Add a Login** to open the login editor.
4. Fill in the connection details, top to bottom: GemStone version, gem host, stone name, NetLDI (service name or port), and your GemStone user/password. **Host User** and **Host Password** are optional — supply them only when the remote NetLDI requires host authentication; leave them blank for a local stone or a guest-mode NetLDI. (Stuck? Click **Help me login** in the login editor for per-field guidance.)
5. Click **Save**, then click the saved login to connect. A "Connecting…" notification reports success or failure, and the status bar shows the active session at the bottom right. If the connection fails, a red item at the bottom left says so; click it to see why.

The **GemStone Version** dropdown lists every version Jasper supports. Pick the version of the stone you are connecting to. A version marked _(not yet downloaded)_ needs a few files first, about 5–40 MB depending on the version and platform (the note under the dropdown gives the exact size): these are GemStone's GCI client libraries, including `libgcits`. Click **Download files** under the dropdown, or log in and accept the offer. **Download Client Libraries…** in the Databases & Versions panel does the same.

- **On Windows** this is GemTalk's Windows client distribution.
- **On macOS and Linux** it is GemTalk's `GemStoneClientLibs` package, published for GemStone 3.7.0 and later. It unpacks into its own `GemStoneClientLibs<version>-<platform>` folder, so it and a full install of the same version can sit side by side, and removing either leaves the other. For an older version, install the full version with **Install Version…**; Jasper finds its library on its own.

These files go in the folder the `gemstone.rootPath` setting names, `~/Documents/GemStone` unless you change it. It is a folder on the computer running VS Code, never one on the server. On Windows the same folder also serves any local databases run in WSL; see [The GemStone folder](docs/windows-wsl.md#the-gemstone-folder-gemstonerootpath) for how the setting is read there.

You can also point Jasper at a library you already have, with the `gemstone.gciLibraries` setting.

**VS Code Remote-SSH isn't supported.** Run VS Code on your own machine and reach the stone on the other machine with a login, as above. A Remote-SSH window installs and runs Jasper on the remote machine instead, which is slow to set up and isn't tested.

### Full local setup (macOS, Linux, or Windows with WSL)

To install, manage, and run a GemStone server locally:

1. Install the extension from the VS Code Marketplace or Open VSX (links above).
2. Open the **GemStone** sidebar (gem icon in the activity bar).
3. Check the **OS Configuration** section: on macOS/Linux run the shared-memory setup if it warns; on Windows+WSL Jasper also surfaces WSL networking and services-file configuration here.
4. Click **Manage Databases & Versions** in the **Databases** section title bar to open the panel, and install a GemStone version from its Versions list.
5. Click **+** (**New Database on This Machine...**) in the same title bar and fill in the form.
6. Start the stone and NetLDI from the database tree.
7. Click **Create Login** on the database to generate a login configuration.
8. Click **Login** to connect and start developing.

Alternatively, run **Quick Setup** (offered in the Databases section when you have no database yet) to do all of the above in one step. Its finished message has a **Connect** button that logs you in with the login it made.

## Windows usage

Jasper runs on Windows in two modes: as a client-only IDE talking to a remote GemStone server, or as a full local server manager backed by WSL. The full Windows/WSL guide — picking a networking mode, writing the hosts file, naming the NetLDI port, the works — lives in **[docs/windows-wsl.md](docs/windows-wsl.md)**.

## Infrastructure Management

Manage your GemStone installation directly from VS Code (macOS, Linux, or Windows with WSL).

### OS Configuration

The **OS Configuration** view surfaces every host-level setting GemStone needs, with one-click actions where possible:

- **Shared memory** — checks `sysctl` on macOS, Linux, and WSL, and warns if `shmmax`/`shmall` are below 1 GB. The setup script applies the change immediately and persists it (a `LaunchDaemon` plist on macOS, `/etc/sysctl.d/60-gemstone.conf` on Linux/WSL).
- **RemoveIPC (Linux/WSL)** — verifies that `/etc/systemd/logind.conf` sets `RemoveIPC=no`, so logging out of the session that started the stone doesn't destroy its shared memory segment.
- **WSL networking (Windows only)** — mirrored vs. NAT detection with an action to enable mirrored mode (see _Reaching WSL from Windows_ above).
- **Services (Windows only)** — detects the `gs64ldi 50377/tcp` entry on both sides and offers write actions.
- **WSL distro version (Windows only)** — warns if the default distro is on WSL 1 and provides an **Upgrade to WSL 2** action.

### Version Management

Versions live in the **Databases & Versions** panel, opened with **Manage Databases & Versions** in the **Databases** section title bar. Releases on this machine are listed with their status, size and release date, and each row offers:

- **Install** — downloads the release archive from GemTalk Systems and unpacks it in one action (automatic DMG mounting on macOS, unzip on Linux, or python3 where unzip is missing). Both halves show their progress and can be cancelled. **Remove** takes away everything it put there.
- **Show in Finder** — open the product directory
- **Open Terminal** — a terminal with that version's GemStone environment set up

The panel header carries **Install Version…**, which lists the versions you do not yet have. A version you already have elsewhere needs no button: put the product tree (or a symlink to it) in your GemStone root and it is listed like any other, and a stone that already runs from such a tree is brought in with **Register Existing…** instead, which records where it really lives.

On Windows, a **Download Files** row action fetches the native Windows client for that version, for connecting to remote GemStone servers; a server install in WSL cannot serve a Windows login. **Download Client Libraries…** in the header fetches the client libraries for any supported version, on every platform.

### Database Management

The **Databases** view shows all databases under your GemStone root directory (configurable via `gemstone.rootPath`, default `~/Documents/GemStone`). Click **+** (**New Database on This Machine...**) in its title bar to open the **Databases & Versions** panel on a form asking for the GemStone version, the base extent, a stone name and a NetLDI name — all on screen at once, with the names already in use listed beside the fields that have to avoid them. Nothing is lost if you leave VS Code to look something up. A database is made by copying an installed version, so on a machine that has none the panel opens on the lists instead and says so, with **Install Version…** waiting in the Versions section below. You do not need one to adopt a database that already exists: **Register Existing…** in the panel header works on a machine with nothing installed.

The extension creates the full directory structure (`conf/`, `data/`, `log/`, `stat/`), writes configuration files (`system.conf`, `gem.conf`, stone config), copies the key file and base extent, and writes `database.yaml`. If the GemStone install has no free key file (`sys/community.starter.key`) to copy, Jasper says so and where to put one, since the stone can't start without it. If it couldn't check (on Windows, WSL failed or didn't answer), it says that instead.

A database that already exists — someone else's stone, or one from another checkout — is added with **Register Existing…** in the same panel instead. It asks for the installation's product directory, reads the GemStone version from that tree's own `version.txt`, and takes the stone and NetLDI names its servers were started under (plus the NetLDI's port, which is what a login for it addresses: a NetLDI name only resolves through `/etc/services`). A registered database lists, starts, stops and gets a login like any other, but Jasper writes nothing inside the installation — only a `database.yaml` in its own directory — so **Delete Database** is disabled on it and **Unregister Database** removes just Jasper's record. The same distinction holds in the sidebar, where a registered row offers Unregister rather than Delete, and neither **Replace Extent** nor the extent backups, which reach for files the installation owns. On Windows the product directory has to be one inside WSL (a `\\wsl$\<distro>\…` path in the folder dialog) — GemStone has no Windows build, so a tree on the Windows side is refused with that reason.

Each database node expands to show:

- **Stone** — status with start/stop buttons
- **NetLDI** — status with port number and start/stop buttons
- **Logs** — expandable list of log files (click to open in editor)
- **Config** — expandable list of configuration files (click to open in editor)

Inline buttons on each database provide:

- **Start** / **Stop** — bring the database's Stone and NetLDI up or down together, in one click; a running database offers Stop and a stopped one Start. It leaves alone whichever of the two is already in the state you asked for, so it can also finish a half-started database, and it stops if the stone does not change state — cancelling the stone's password prompt cancels the whole thing rather than taking the NetLDI down anyway. Not offered when one of the servers is **Running outside Jasper** (see below) — Jasper cannot stop that server, and starting the other half beside it would only collide with it. Also in the Command Palette as **GemStone Admin: Start Database** / **Stop Database**, which asks which database.
- **Show in Finder** — open the database directory
- **Open Terminal** — launch a terminal with all GemStone environment variables pre-configured
- **Create Login** — generate a login pre-filled with the database's connection details
- **Replace Extent** — replace the stopped stone's extent with a fresh base extent (deletes old extent and transaction logs)

The right-click menu also has **Delete Database**, which removes the database directory (the stone and NetLDI must be stopped first).

#### Server status

A stone or NetLDI row shows one of:

- **Running** — Jasper can see it and a connect should succeed.
- **Stopped** — nothing of it is running.
- **Running — not responding** — `gslist` lists it but reports it unhealthy; it may be holding a stale lock, which its row in the Databases & Versions panel offers to clear.
- **Running — not connectable** (stone only) — the stone is healthy, but a login has to come in through its NetLDI and that NetLDI is not usable, so a connect will fail.
- **Running outside Jasper** — the process is alive on this host but was started outside Jasper's environment. See below.

Only plain **Running** means a connect is expected to work; the others say why it will not, rather than showing a healthy status that a failing login then contradicts.

#### Servers started outside Jasper

Jasper runs its own `gslist` against the root it manages, and GemStone servers register in the `locks/` directory of whatever `GEMSTONE_GLOBAL_DIR` they were started with. A stone or NetLDI started by hand — from a shell whose GemStone environment differs from Jasper's — therefore registers somewhere Jasper does not look, and `gslist` alone would report it as _Stopped_ while the process is plainly alive.

Jasper cross-checks the host process table against its own `gslist` and marks such a server **Running outside Jasper**, with its PID and registration directory in the row's tooltip. Connecting to that database — or the row's **Restart Under Jasper's Environment** action — offers to stop the external servers and start them again under Jasper's environment, so they land in the directory Jasper manages. The prompt warns that restarting the stone drops any uncommitted sessions, and offers **Connect as-is** if you would rather leave the running servers alone.

Because two databases can use the same stone name, Jasper stops a server only when it can confirm from the paths that server was started with that it really is the managed database's. When it cannot, it says so and does not offer the restart. If a stop or kill fails, Jasper reports both names, the PIDs, the registration directory, and the `gslist` invocation that will show the servers where they actually are, so the situation can be finished by hand.

### Processes

A database's own stone and NetLDI are shown on its row in the **Databases & Versions** panel, with version, PID, port and status, and Start/Stop for each.

Stale processes — where `gslist` reports a `frozen`, `killed`, or `exe deleted` status — are marked, and a **Delete Stale Lock File** action lets you remove the orphaned `*.LCK` after Jasper confirms the recorded PID is either gone or has been reused by an unrelated process. (On macOS, `gslist -c` can't detect a recycled PID on its own, so this manual step is sometimes necessary; see [docs/mcp-server.md](docs/mcp-server.md#limitations) for context.)

A server started outside Jasper's environment does not appear in Jasper's own `gslist` at all; it shows on its database's row as **Running outside Jasper** (see [Servers started outside Jasper](#servers-started-outside-jasper) above), which is also where **Restart Under Jasper's Environment** is offered.

Beside Processes, **Session Processes** lists every session logged in to the stone, since each is a gem process of it — yours, other people's, topaz and other tools, and GemStone's own gems — each with its user, session number, gem process, host and how long ago it logged in. A stone with no database on this machine gets the same list under **Other Logins**, once per stone however many of your logins reach it. Only a logged-in session can ask a stone who else is on it, so the list needs a session of this window on that stone; without one it says so. It is read when the panel shows it, when you press its **Refresh**, and when you log in in this window. After a logout in this window, Stop Session or Kill (both log in briefly to do their work), it is read two seconds later rather than at once, since the stone lets a gem go a moment after the logout returns; the row of a session Stop Session or Kill ended goes at once.

Each row's own number is GemStone's (`GemStone session 5`). A session of yours in this window is also marked `Jasper session 3`, the number its login row shows and its tooltip names. One still running a run you stopped is flagged `⚠ still running a stopped run`, and the "still running" notice's **Show in Sessions** button opens the panel at that row. The list's header gives the stone's commit-record backlog, `3 commit records`, read again with the list. Once that backlog reaches the size at which the stone asks sessions to abort (`STN_SIGNAL_ABORT_CR_BACKLOG`), the session holding the oldest commit record is flagged with the backlog's size, `⧗ holds back 27 commit records`: until it commits or aborts, the stone can't reclaim the space behind it. Several sessions can hold the same oldest record, and each is then flagged `⧗ one of 3 sessions holding back 27 commit records`: all of them must commit or abort. The count is as of the list's last read.

**Stop Session** on a row ends that session with `System stopSession:`, after warning that whatever it hasn't committed is lost. If the gem doesn't answer, Jasper says so and offers **Kill**, which ends the session by ending its gem's process — SIGTERM, then SIGKILL if the gem is frozen — after checking, before each signal, that the process is still that session's gem. Both are offered on your own sessions in this window too, since Jasper can't always tell a healthy session from a stuck one; they end it without asking about uncommitted changes, then log that Jasper session out (the session's own **Log out** asks first). Neither is offered on GemStone's own gems. Each button appears only where it can work: seeing other sessions needs the **SessionAccess** privilege, and Stop Session needs **SystemControl** too (DataCurator and SystemUser have both); Kill appears only on a gem running on this machine (inside WSL, on Windows) that your own account may end (`kill -0`), and not on a `topaz -l` session, whose process is topaz itself. Where a gem runs is judged by the stone's own hostname, not by the login: a stone reached through an ssh tunnel or a container's published port is logged in to as `localhost`, but its gems are on another machine, so it gets no Kill.

### MCP Server

Jasper can serve MCP tool calls so Claude Code and Claude Desktop work directly against your GemStone session. Only one VS Code window serves it at a time — the socket is machine-wide — and it runs against the **active session of whichever window owns the server**.

Because that is a fact about the _window_, it is reported where there is one per window. The **Databases** section header reads `MCP: this window`, `MCP: other window` or `MCP: unclaimed` at a glance, and its server button opens the **MCP Server** tab (`GemStone: Show MCP Server`), which is the one place to see and change everything: the session being served, the socket path and HTTPS endpoint (click either to copy), **Claim MCP Server**, **Stop MCP**, **Refresh** — and, when another window holds the server, that window's name as its title bar shows it, its workspace, pid and session — with the path clickable to switch to that window where doing so would actually reach it (an extension cannot focus another window directly; opening its folder is the only lever, so the jump is withheld, with the reason, where the folder does not identify the window). Each value carries the sentence that explains it, rather than hiding it on a tooltip the way the old pane had to. Taking the server over is **Ask It to Release**, which needs no navigation at all: it has the owning window let go and then claims here — a bound socket is only ever released by its owner, and the old MCP pane had no way to release at all. If that window is running a Jasper too old to answer, you get a timeout rather than a hang, and can open it and use **Stop MCP**. In **Logins & Sessions**, the session actually being served is marked `· MCP`.

`GemStone: Show MCP Server`, `Claim MCP Server`, `Stop MCP Server`, `Ask the Other Window to Release MCP`, `Copy MCP Server URL`, `Copy MCP Socket Path`, `Install MCP TLS Certificate` and `Open MCP Inspector` are in the Command Palette. Turn the whole thing off with the **`jasper.mcp.enabled`** setting — no socket, no HTTPS listener, no client configuration written, and those commands leave the UI rather than failing when used. The MCP Server tab stays available even then, since it is what tells you MCP is off. See the [MCP Server design doc](docs/mcp-server.md) for the full picture.

## IDE Features

**What do the symbols mean?** Jasper marks things with small symbols, colours and text styles of its own. Click the `?` in the title bar of a GemStone view or panel to open the **Symbol Guide** at that view's section, or run **GemStone: Symbol Guide** for all of it. The guide draws each icon and style as it looks in your theme. The same list is in [docs/reference/symbols.md](docs/reference/symbols.md), with the icons described in words. The Debugger, the Enhanced Inspector and GemStone Search also have a `?` inside the panel, which shows the list over it.

### Logins & Sessions

The **Logins & Sessions** view stores connection configurations for your GemStone databases and shows the live sessions started from each one. Each login specifies:

- GemStone version and GCI library path
- Host, stone name, and NetLDI
- GemStone and host credentials
- Optional per-login export path template

Logins are kept in your VS Code user settings, under `gemstone.logins`; a list in a folder's `.vscode/settings.json` is ignored. That setting's description says how to take them to another machine.

**Where passwords are kept.** Each of a login's two passwords, GemStone and host, is either filled in or left blank, and the **Keep saved passwords in the OS keychain** box below them decides where a filled-in one goes:

|                                                             | Password filled in                                       | Password left blank                  |
| ----------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------ |
| **Box checked** (the default for a new or duplicated login) | kept in your operating system's password store           | asked for when you log in, if needed |
| **Box unchecked**                                           | saved as plain text in your VS Code user `settings.json` | asked for when you log in, if needed |

So, for example, you can keep the host password in the keychain and be asked for the GemStone password every time. If the keychain can't be written when you save, Jasper asks whether to save the passwords as plain text instead (the box is then unchecked) or not to save them, so you are asked for them when you log in. If the keychain can't be read when you open a login, the editor shows it read-only, since saving would erase the passwords kept there, with **Edit anyway** for when you'd rather type them again; logging in says so too, then asks for the passwords. The password store is reached through VS Code: Keychain on macOS, Windows' built-in credential encryption, and GNOME Keyring or KWallet on Linux. Plain text in `settings.json` also ends up in anything that copies it — backups, a dotfiles repo, Settings Sync. When Jasper finds a login whose password is in plain text, it offers once to move it to the keychain. A password in the keychain stays on this computer: on another computer that syncs your settings, Jasper asks for it until you save it there. On Linux with no keyring running, VS Code falls back to a weaker store of its own and says so; install GNOME Keyring or KWallet to avoid that.

Each login is a row in the tree; click **Login** to start a session, which appears as a child beneath it. A login with no children is idle; a login with children is connected — so the tree itself shows what's running.

**Login rows** offer Edit, Duplicate, Delete, and Login. A login **cannot be edited or deleted while it has an active session** — log out first. **Session rows** (the children) offer:

- **Begin Transaction** / **Commit** / **Abort** — transaction control. Begin and Commit appear only when this session can use them: Commit needs the session to be in a transaction, and Begin only applies in **manual** mode when it is not. Abort is always offered. All three are in the Command Palette as **GemStone: Begin Transaction**, **GemStone: Commit** and **GemStone: Abort**; from there they act in the current session, and Commit and Abort name it before they act
- **Auto-Commit** — the button whose icon is the state: a slashed sync turns it on, a plain one turns it off, and an error one, on a session whose commit failed, offers to abort, show the conflicts or turn it off. With it on, each change is committed as it is made, and Abort no longer takes one back. The row says `· auto-commit ON`, `· auto-commit off` or `· auto-commit FAILED`. Also on the right-click menu and the Command Palette as **GemStone: Toggle Auto-Commit for This Session**; `gemstone.autoCommit.enableForNewSessions` decides where a new session starts. It needs **Auto-Begin** mode. [How it decides when to commit](docs/explanation/auto-commit.md)
- **Session Configuration** (gear) — open this session's stone and gem configuration in its own editor tab, where the runtime-settable values can be changed, with Undo/Redo for a change you want back
- **Logout** — disconnect
- **Set Transaction Mode**, **Export** and **Make Active Session** (context menu)

Each session row also says which **transaction mode** it is in, beside its session number — `Session 3 (3.7.5) · Manual · not in transaction`. Hovering explains what the mode means.

The session Claude Code and Claude Desktop run their GemStone tools against is marked `· MCP` in its description — see [MCP Server](#mcp-server), which is set up from the **Databases** header rather than from a session row, since it belongs to the window.

**Open Workspace** is in this view's title bar rather than on a session row: a workspace runs against the _active_ session (as Display It and Inspect It do), so it is not something you do "to" one session in particular. **Ping** lives on a session row in the **Databases & Versions** panel, which has the room to show its answer beside the row that asked.

The active session (used for code execution) is highlighted, and the status bar shows which session is active; click it to change the active session. A notebook names it too, in its kernel label, and in multiple-session mode so does a workspace, on a line above its first line — both redraw when the active session changes. In multiple-session mode the status bar names it as `Session 3 · DataCurator on gs64stone (localhost)`. The number is the one on that session's row, so two logins to the same stone as the same user can be told apart.

#### Transaction modes

GemStone gives a session one of three transaction modes, and the mode decides what Commit, Abort and Begin do:

- **Auto-Begin** — a new transaction starts automatically after every commit or abort, so the session is always inside one. This is GemStone's default. It is convenient, but an idle session holds a commit record open and holds back the repository's reclaim.
- **Manual** — commit and abort leave the session _outside_ a transaction; **Begin Transaction** puts it back in. Nothing can be committed while it is outside one.
- **Transactionless** — the session is not in a transaction, so it cannot commit; switch it to Manual or Auto-Begin to write. The cheapest mode for the repository, but its view is refreshed automatically at any moment, so what it shows can change under you. GemStone intends it for idle sessions.

The **status bar** carries the selected session's mode on the left: a filled circle when the session is inside a transaction, a hollow one when it is outside, an eye for transactionless, and a question mark when the state could not be read. A `*` after the mode, as on an unsaved file, means the session has changes it hasn't committed; it is checked again after every change Jasper makes (a save, an Execute It, an edit in the Inspector or Debugger, a change in the Explorer, a notebook cell), and after each commit and abort, but not while a run holds the session. Hovering it says what the mode means and what the session can do; **clicking it changes the mode**. It is also **GemStone: Set Transaction Mode** in the Command Palette, on a session row's context menu in Logins & Sessions, and a button on the session row in Databases & Versions.

Changing the mode **aborts the current transaction** — GemStone does that as part of switching — so Jasper asks first and tells you how much is at stake. Any session in Manual mode also has the gem service the stone's SigAbort on its behalf — whether you switched it there or the stone handed it out that way at login — so a session left sitting outside a transaction is not forcibly aborted.

Outside a transaction you can still _change_ things; GemStone refuses only the commit. So Jasper still warns you at logout about uncommitted work in a session that is between transactions — it just does not offer to commit it, since that could only fail. When the stone does refuse a save with "not inside of a transaction", Jasper names **Begin Transaction** as the way on. More detail: [Transaction modes](docs/reference/transaction-modes.md).

**Logging out with unsaved method or class tabs asks about them too.** Saving a tab only compiles it into the session, and a logout discards whatever isn't committed, so the logout question names the unsaved tabs and offers **Save, Commit & Log Out**: it saves each tab, class definitions first, then commits, and stays logged in if a tab doesn't compile or the commit fails. **Logout Anyway** discards the edits and closes their tabs. When a session ends without asking — its gem stopped or killed from **Session Processes**, its database stopped, a backup restored, or a run that ignores Force Stop — Jasper says why it couldn't ask, and leaves the unsaved tabs open so you can copy their text.

**When a commit does not land, Jasper says which of the two things happened.** A commit the stone _refused_ — another session committed over an object you changed — is not a malfunction, and retrying it cannot work, so it is reported as `Commit refused — Write-Write on 2 objects. Abort for a fresh view, then try again.` **Show Conflicts** on that message lists every object that collided in the **GemStone GCI** output channel — oop, class, and enough of its printString to recognize it (`12086785  SymbolDictionary  aSymbolDictionary( name: #'UserGlobals' )`), over an `Object _objectForOop:` you can paste into a workspace. **Inspect…** opens a conflicting object in the Inspector directly, picking from a list when there are several. A commit that _failed_ with an error still reports the stone's own words. Claude's `commit` tool answers the same way.

#### Single vs. multiple sessions

By default Jasper runs in **single-session mode**: each login may have at most one session at a time. This keeps a simpler mental model — there is one session, so the active session, the GemStone Explorer, and any open workspace can never point at different sessions.

If you need concurrent connections, enable the **beta** multiple-session mode:

```jsonc
// settings.json
"gemstone.sessionMode": "multiple"
```

The only difference is cardinality: a login may now have several session children, and its **Login** action stays available while connected so you can start more.

> **Note:** In multiple-session mode, an open method editor stays bound to the session that opened it even after you switch the active session, so the active session, the Explorer, and an open editor can point at different sessions at once. Its tab carries that session's number as a badge, with the full session in the tab's hover, and a debugger or inspector adds it to its title — _Inspector · Session 3_ — and the debugger to its subtitle as well. A workspace, and a notebook on the default kernel, are not bound: they run in whichever session is active, and say which. A notebook can be pinned to one session by picking that session's kernel.

> **Breakpoints follow the editor, not the active session.** Because an editor stays bound to the session that opened it, a breakpoint set in that editor is armed in that session's gem — so it stops the code you are looking at rather than the session that happens to be selected. **Enable All**, **Disable All** and **Remove All Breakpoints** go the other way and sweep _every_ logged-in session, because VS Code keeps a single breakpoint list for the whole window. See [Breakpoints](#breakpoints).

### Code Execution

With an active session, execute Smalltalk code from any editor:

| Command    | macOS   | Windows/Linux | Description                                     |
| ---------- | ------- | ------------- | ----------------------------------------------- |
| Display It | Cmd+K D | Ctrl+K D      | Evaluate selection and show the result inline   |
| Execute It | Cmd+K E | Ctrl+K E      | Evaluate selection silently                     |
| Inspect It | Cmd+K I | Ctrl+K I      | Evaluate selection and show result in Inspector |

By default, **Display It** shows its result as a non-destructive inline overlay — an annotation that is not part of the document, so the file is never modified. Hover the result for **Copy** and **Output** actions; **Enter** inserts the full result into the document, **Backspace** or **Escape** dismisses it. Set `gemstone.displayItMode` to `"insert"` for the classic behavior of inserting the result as editable text.

Long-running expressions show a progress notification with a Cancel button. One press asks the gem to stop at a safe point; if the run is still going about 1.5 seconds later, Jasper stops waiting and frees the editor, and a notice says the stopped run is still going. Its **Force Stop** ends the run and keeps the session and its uncommitted changes; only code that catches every exception ignores it, and then Jasper offers to log the session out. Throwing a stopped run away runs its `ensure:` blocks, after Cancel or when you close the debugger on it; VS Code stays usable while they run, and one that hangs is handled like any run that ignores the stop: Force Stop, and if that can't end it, Log Out. The **GemStone Transcript** output channel captures transcript output from the session.

### GemStone Explorer

The **GemStone Explorer** is the primary way to browse and edit code, and the view to reach for first. It lives in its own activity-bar container as a set of linked panes — **Actions & Navigation**, **Dictionaries**, **Class Categories**, **Classes**, **Hierarchy**, and **Methods**. **Class Categories** and **Hierarchy** start collapsed, so the panes that are open have room to be resized. A pane you collapse stays collapsed: navigating — **Go Back** / **Go Forward**, a trail row, a GemStone Search hit, Go to Definition, clicking a class in **Hierarchy**, a jump from the Inspector or the debugger — highlights rows in the panes that are open and never re-opens one that is not, and when you do open it again it is already sitting on the right row. Asking to be taken somewhere specific still opens the pane that holds it, such as a GemStone Search result on a dictionary or a class category. **Actions & Navigation** sits at the top: a row of the controls you reach for while developing — **Go Back**, **Go Forward**, **Recent Locations**, **Clear Navigation History**, **Refresh**, **Commit**, **Abort**, a full-locations/selectors-only toggle for the list, **Open Workspace** and **Undo** — over a line naming where you are now and the trail of the methods you have been reading. Your open editors appear as ordinary editor tabs; a status-bar button tallies them and closes them all at once (**GemStone: Close All GemStone Editors**).

Selecting down the panes narrows what the next one shows. Click a method to open its source; **Cmd+S** (Ctrl+S) compiles it back to GemStone. Class definitions and comments are editable the same way. A single click previews a method in one reusable tab, so clicking another replaces it — double-click a method (or use **Keep Method Open**) to keep it open while you browse others.

Beyond browsing, the Explorer is where the code-changing operations live:

- Filter the Dictionaries, Class Categories and Classes panes by name, with `*` as a wildcard; the Methods pane's Filter button opens VS Code's own find box inside the pane, whose toggle hides the rows that don't match, and an instance variable's context menu filters the pane to the methods that read, write or reference it
- Group methods by category, or list them flat
- See the instance and class sides at once: the Methods pane's **Show Instance and Class Methods Side by Side** button opens **Instance Methods** and **Class Methods** lists side by side in the Panel, with a **Source** view beside them. Clicking a method in either expands it to show its source under it, set off by a bar and coloured as code, and shows it in the Source view; double-click to open it for editing. While they are open the Methods pane shrinks to a **Show Methods Here Instead** link, which puts the methods back, as pressing the button again does; jumps to a method select and expand it in the lists. Class-side methods have an orange method icon wherever they are listed, and a `C` on their editor tab
- Add, rename, and delete dictionaries, class categories, classes, method categories, methods, instance variables, and class variables
- Deleting first looks for what still references the target: nothing does, and it just goes (and says so); something does, and you are shown the methods before you decide
- The refactorings — rename, extract/inline method and temporary, change signature, move/push up/push down method, instance-variable structure changes, extract superclass, split class — each previewed before it is applied
- Browse senders, implementors, references, and the class hierarchy
- Retrace your steps: **Go Back** / **Go Forward** (`Ctrl+-` / `Ctrl+Shift+-` on macOS; `Ctrl+Alt+-` / `Ctrl+Shift+-` on Windows and Linux) walk method by method through what you have been reading, reopening each tab; the dictionaries, classes and categories you passed through name the pinned line above the trail rather than taking steps of their own, and **Recent Locations…** lists everywhere you have been including them. A method is listed once, at its most recent visit, so returning to one moves its row instead of repeating it. The trail is per session — switching sessions switches it, logging out clears it, and **Clear Navigation History** empties it by hand. A press with nothing of Jasper's left that way falls through to VS Code's own Go Back / Go Forward
- Working inside one class makes every trail row read `TheClass>>…`; the pane's list toggle drops the class from each label, leaving the selectors, and moves the class to the dimmed column beside them (`gemstone.explorer.navigationSelectorsOnly`)
- Drag and drop methods between categories, classes onto a class category to refile them, and classes between dictionaries

### System Browser

> **Note:** the System Browser is **frozen** — the older, five-column browser that predates the **GemStone Explorer** above. It works today, but it is not being extended, and how long it keeps working is not guaranteed: new features land in the Explorer. Prefer the Explorer unless you specifically want this layout. Why, and the one gap that is still browser-only: [docs/explanation/system-browser-and-explorer.md](docs/explanation/system-browser-and-explorer.md).

Open with **Cmd+K B** (Ctrl+K B), or from the Command Palette via **GemStone: Open System Browser (Classic)**. It is deliberately not offered as a button anywhere, so the Explorer is what you meet first. The browser provides a five-column layout:

- **Dictionaries** — your symbol list dictionaries
- **Class Categories** — classes grouped by category
- **Classes** — class list with hierarchy toggle
- **Method Categories** — method categories with `** ALL METHODS **`
- **Methods** — method selectors

Click a method to view and edit its source. **Cmd+S** (Ctrl+S) compiles changes back to GemStone. Class definitions and comments are also editable.

Context menu operations include:

- Add/delete/rename dictionaries, categories, classes, and methods
- Move classes between dictionaries, reclassify by category
- Drag-and-drop methods to recategorize
- Drag-and-drop classes between dictionaries
- Browse references, senders, implementors, and class hierarchy
- Run SUnit tests on a class

### Object Inspector

**Inspect It** opens an object in the **Inspector**, an editor tab beside your code. It presents the object as tabs — **Slots** for named instance variables (click the **Name** column to sort alphabetically or by the class's declaration order), with any dynamic instance variables the object holds listed below them under a heading of their own, **Items** or **Entries** for what a collection or dictionary holds (paginated for large ones), the full **Print** string, **Bytes** for byte objects — a dump headed by its columns, showing the index each line starts at, in hex or decimal — **Meta** for the class behind it — name, superclass, class category and OOP, over sub-tabs for instance methods, class methods, definition and comment, matching the Enhanced Inspector's own Meta tab, where right-clicking a selector offers **Browse Method** to open it in the GemStone Explorer — and **Evaluate** to run an expression with the object bound to `self`, on the editor's own `Ctrl+K` `D`/`E`/`I` for Display, Execute and Inspect It, with the names in scope listed beside it — grouped by the class that declares them, a dynamic instance variable as the expression that reads it, and the receiver's own size for a collection — to click in or copy. The editor tab is named as Jadeite captions its inspector: the class, plus a character or byte count for a String or ByteArray. A paged tab offers **Load all** beside **Load more**; because each page is a round trip that holds the session, one **Load all** click reads 5,000 rows and then says so — click again for the next 5,000, or click the setting named in that note, `gemstone.inspector.loadAllPageLimit`, to open it and read more per click. **Filter…** on the **Slots**, **Items** or **Entries** tab opens VS Code's input box and narrows the tab to the rows whose name, index or key, or shown value, contains what you type (`*` is a wildcard), as the Explorer's Methods pane does, with the match in bold and a long value shown from just before it; it searches only the rows already loaded, and says so. Double-click a row to open that object in a new column to the right, so the trail you followed stays on screen; on the **Entries** tab, **Inspect Key** and **Dive into Key** on a row's context menu open the entry's key rather than its value; a row's context menu also copies its printString or OOP, browses its class in the GemStone Explorer, edits its value in place, and removes an element or key from a collection or dictionary, or a dynamic instance variable, after asking. Select several rows with Ctrl+click (Cmd+click on macOS) or Shift+click, and the menu acts on all of them: it copies their printStrings or OOPs one per line, browses their class when they share one, and removes them all in one step after asking once. **Add…** on the **Items** or **Entries** tab adds what an expression answers, or a key and its value; an edited value's row, and a row you added, offer a revert button that puts it back as it was. An object you may not change, being invariant or outside what your object security policy lets you write, says so on its tab and offers none of these. A status line along the bottom says what is selected in the column you're working in and what just happened, such as a value changed and committed, a page loaded, or an evaluation that failed. To inspect what the GemStone Explorer shows, right-click a dictionary, class or method there and choose **Inspect**. Inspecting the same one again, or the same global again from the Explorer's **Globals** view, focuses the Inspector already open on it rather than opening a second tab for it.

#### Enhanced Inspector

With the optional server-side support installed (GemStone 3.7.5+), a second inspector is available: the **Enhanced Inspector**, the same tabbed, miller-column shell but with rich per-class object views in the style of Glamorous Toolkit. When you connect to a stone that lacks the support, Jasper offers to install it (together with the refactoring engine and regex support); the `gemstone.serverSupport.autoInstall` setting (`ask` / `always` / `never`) controls that prompt. Everything described above works with no server support at all, on GemStone 3.6.2 and later.

Installing the support does not by itself change what **Inspect It** opens. The Inspector described above is the default on every session, because it is the only one that works on every supported stone — so what you learn about it holds wherever you log in. To reach the Enhanced Inspector, set `gemstone.inspector.preferred` to `auto`, or run **GemStone: Switch to Enhanced Inspector** from the Command Palette. The palette offers only the switch to the Inspector you are not on, so its name tells you which one the next **Inspect It** opens: while it says **Switch to Basic Inspector**, you are on the Enhanced one. Inspectors already open are left alone; the choice applies to the next **Inspect It**.

### Search and Navigation

- **Senders Of** — find all methods sending a selector (editor context menu or browser)
- **Implementors Of** — find all implementations of a selector
- **Browse References** — find methods referencing a dictionary or class
- **Search Method Source** — full-text search across method source code
- **GemStone Search** — paste a method name (`Object>>printString`, `String class>>new`, a GsNMethod's print string, or a frame copied from the debugger) to go straight to that method, or to the class it inherits it from. Open it with Ctrl+Shift+A / Cmd+Shift+A, or with the GemStone gem button in the title bar of VS Code's own Search view (the magnifying glass). If text of up to 100 characters is selected on one line in the editor, the button searches for it. The button shows even when you're not logged in, and then says you need to log in first. While logged in, you can also right-click text selected on one line in any editor and choose **Search in GemStone**. Its **Settings** tab finds Jasper's own settings by name or by words in their description. It works before you log in: the gear button in the title bar of the **Databases** view opens it, listing every setting. Select a setting to see its value, where it is set and its choices; double-click it to open it on the Settings page
- **Class Hierarchy** — view superclass chain and subclasses
- **Workspace Symbol** (Cmd+T / Ctrl+T) — search classes and methods across both local files and the active GemStone session
- **Go to Definition** (Cmd+Click / Ctrl+Click / F12) — jump to implementors of a selector or a class definition

### Debugging

When code execution hits an error, a **Debug** button opens the GemStone
Debugger — a Smalltalk-style panel in its own editor column, with the frame's
source in the pane directly below it. A halt in a Smalltalk notebook cell, or a
breakpoint in a method the cell calls, opens it directly:

- Full stack trace with `ClassName >> #selector` frame names
- The top frame's source opens with the debugger; selecting another frame swaps it
- **Receiver**, **Instance variables** and **Arguments & Temps** panes, with
  drill-down into any value and single-level revert of an edited slot
- Step Over, Step Into, Step Through, Restart Frame, Run to Cursor and Resume
- Evaluate an expression in any frame's context, and see values inline in the source
- Save the source pane to recompile and re-enter the method (edit-and-continue)
- Right-click a frame to **Browse** it — the GemStone Explorer cascades to the
  class the running method is defined in and opens that method

The older VS Code (DAP) debugger has not been removed — the `gemstone` debug
type is still registered — but nothing offers it any more, and it is not a route
you can take from the Run and Debug view: attaching needs the GCI session id and
the suspended process's OOP, which only a halt knows. Treat it as dormant.

### Breakpoints

Breakpoints live in VS Code's own breakpoint list, so the familiar gutter,
checkbox and Enable/Disable/Remove All controls all drive GemStone. Each one is
applied to the session as a step-point break.

**A GemStone breakpoint is tied to the compiled method it was set in.** It lives
in the gem, not the repository — no `commit` persists it — so it goes away when
the thing it was set in goes away:

- **logging out** clears it, from VS Code's list as well as the gem, so no marker
  is left for something that no longer exists. Unlike a breakpoint on a file, it
  does not come back when you reopen the window;
- **recompiling the method** clears it too. The recompile replaces the method, and
  after an edit the same step point may be a different expression — so the
  breakpoint is dropped rather than quietly moved somewhere you didn't put it.

- **Only in a method editor.** A breakpoint names a step point in a method that
  lives in the gem, so a `gemstone://` method editor with no unsaved edits is
  the only place one can be set. Not a workspace, not a `.gst` file, and not an
  **Executed Code** (doit) frame in the call stack — a doit's method is compiled
  for that one execution and gone afterwards, so a breakpoint on it could never
  be hit again. The gutter is simply not offered in those, so there is nothing to
  click and nothing to refuse. (Turning on VS Code's own
  `debug.allowBreakpointsEverywhere` puts the gutter back everywhere; a
  breakpoint set that way is taken back out with a message saying where it
  belongs.)
- **Unsaved edits hold a method's breakpoints as they are.** Step point numbers
  come from the compiled method, and VS Code moves its breakpoints as you type,
  so while an editor is dirty the two describe different code. No new breakpoint
  is accepted — it is taken back out of the list, with a message naming the two
  ways on: save the method, or **File: Revert File** to drop the edits. What is
  already set is left alone rather than re-applied against positions that have
  moved, so it is still there, on the same step points, once the editor is clean
- **Line breakpoints** — click the editor gutter in a `gemstone://` method. A
  gutter click means "this line", and lands on the leftmost step point on it. A
  click below the method's last statement has no step point to land on, so it is
  taken back out with a message rather than left as a dot that never stops
- **Step-point breakpoints** — a Smalltalk line usually holds several step
  points. **Toggle Breakpoint at Cursor** (`Shift+F9`) breaks at the step point
  under the caret, not the first one on the line, and the token that will
  actually break is outlined
- **Enable / disable** — per breakpoint from the Breakpoints view checkbox or
  **Enable/Disable Breakpoint at Cursor**. A disabled breakpoint stays set in the
  gem so re-arming it is instant; its token marker turns grey and faded, matching
  the grey the gutter dot goes
- **A breakpoint belongs to the session its method came from.** A method editor
  stays bound to the session that opened it, so a breakpoint set in it is armed
  in _that_ session's gem — not in whichever session happens to be active. With
  one session live there is no difference; with several, this is what makes the
  breakpoint stop the code you were looking at. A row in the **GemStone
  Breakpoints** view can likewise only act on a method from the session the view
  is reading
- **All at once** — **Enable All**, **Disable All** and **Remove All
  Breakpoints** act on every GemStone breakpoint in **every logged-in session**,
  including any set outside Jasper by topaz or a `halt` left in the code. VS Code
  keeps one breakpoint list for the window, so "all" means all of it: sweeping
  only the active session would leave rows reading _disabled_ over breakpoints
  that still stop execution. If one session's gem refuses, the others are still
  swept and the message names the one that failed
- **Clear All Breakpoints in Method** drops every breakpoint in the method you
  are in
- **Conditional breakpoints** — a breakpoint can carry a Smalltalk expression and
  stop only when it answers `true`. Set one VS Code's way (right-click the gutter
  → _Add Conditional Breakpoint_, or _Edit Breakpoint_ on an existing one), or
  Jasper's: **Edit Breakpoint Condition at Cursor** from the editor's right-click
  menu, the _Add/Edit condition_ link on the step-point hover, or the **Edit
  Condition…** icon on a row in the **GemStone Breakpoints** view. The condition is written at the end of the
  line it guards, dimmed, as `Break if each > 900`, so you can read it without
  going looking for it, and
  the gutter shows VS Code's own conditional-breakpoint icon. Set
  `gemstone.breakpoints.showRulesInEditor` to `false` if you would rather not
  have it there (it covers log messages and triggers too) — the icon, the hover
  and the Breakpoints view still show it.

  The expression is evaluated **in the suspended frame**, so it can name the
  method's arguments and temporaries, the block's own variables, `self`, instance
  and class variables, and anything in your symbol list — `amount > 100`,
  `each isNil`, `self isReady not`. It must answer `true` or `false`: a condition
  that answers anything else, or that cannot be evaluated at all, stops at the
  breakpoint and says why, rather than silently never stopping.

  GemStone has no conditional breakpoints of its own — a method breakpoint always
  stops the process and tells the client — so Jasper evaluates the condition
  afterwards and resumes the process when it does not hold. A skipped hit costs
  three round trips to the stone (two to judge the condition in the suspended
  frame and read the answer, one to resume), and a fourth when it logs. Over a
  slower link that grows with the latency, so a condition that skips tens of
  thousands of hits will be felt. Past a second and a half a cancellable progress
  notification appears (inside Execute It, Execute It's own notification stands
  for it), and cancelling ends the run at whatever hit it has reached, quietly,
  as any Cancel does; a
  condition that runs slowly, or never finishes, can be cancelled the same way.
  Code that ignores the stop is treated as anywhere else in Jasper: after about
  1.5 seconds Jasper stops waiting and offers **Force Stop**.
  Your code is never rewritten or recompiled to make any of this work, and nothing
  is written to the repository. A breakpoint reached while skipping still stops if
  _it_ has no condition, and an error raised by your code while skipping opens the
  debugger on the error, not on the breakpoint being skipped past.

  Conditions, logpoints and triggers hold for the **whole run**. Resume and Run
  to Cursor in the GemStone Debugger pass over the same hits the first stop did,
  so opening the debugger part way through does not switch them off. Stepping is
  never filtered: a step stops at the next step point, whatever rule is on it. A
  `Transcript show:` in the code being skipped is written to the Transcript output
  and the run carries on

- **Triggered breakpoints — stop here, but only once that has happened.** Tell a
  breakpoint to stay out of the way until another one has been reached:
  the **Break Only After…** icon on a row in the **GemStone Breakpoints** view,
  **Edit Breakpoint Trigger at Cursor** from the editor's right-click menu, or the
  _Break only after…_ link on the step-point hover. Each offers every other
  breakpoint in the session. Until the trigger is reached the
  breakpoint is passed over; afterwards it stops as usual, and its own condition
  (if it has one) still has to hold. The line says `Break after Account>>deposit: @4`
  so a breakpoint that is deliberately not stopping cannot be mistaken for a
  broken one, and the Breakpoints row says it too.

  Arming lasts for **one run**, through any stops in the debugger along the way,
  and starts over on the next. A trigger that goes on to stop the run arms what
  waits on it first, so Resume carries on with it armed, and a _logpoint_ makes a
  good trigger because it arms without stopping. Several breakpoints can wait on
  the same one. A breakpoint waiting on one that is disabled or removed stays
  disarmed, and its label says so (`Break after Account>>deposit: @4 (disabled)`).
  Removing a breakpoint drops its trigger too. The arming costs nothing per hit: it rides along in the same judgement
  that already handles conditions, so it is a flag flipped in the gem rather than
  another round trip.

  This is not VS Code's own _Add Triggered Breakpoint_ — that menu item belongs to
  VS Code's debug UI and records the relationship somewhere no extension can read,
  and it arms only inside a live debug session, which a Jasper run does not have.
  It stays in the gutter menu because it is hung off the same contribution that
  gives Jasper a breakpoint gutter at all; use the two commands above instead. A
  line just under it in that menu, _⚠ Add Triggered Breakpoint doesn't work in
  Jasper yet_, says so and points to them.

- **Logpoints — print without stopping, and without editing the method.** Right-click
  the gutter → _Add Logpoint…_ and type a message. Every time the breakpoint is
  reached, the message is written to the **GemStone Logpoints** panel in Output
  and execution carries straight on, even after the debugger has opened on the
  run. It is the `Transcript show:` you would
  otherwise add — except there is nothing to compile, nothing to commit, and
  nothing to remember to take out afterwards, and it works on code you cannot or
  should not edit.

  `{…}` in the message is an expression, evaluated in the suspended frame with
  exactly the scope a condition gets: `each={each} running={running}`,
  `{self orders size} orders for {self label}`. Each placeholder is printed for
  you, so write `{each}` rather than `{each printString}`; GemStone has no
  `displayString`, so a String logs with its quotes. However many placeholders a
  message has, it costs one evaluation.

  Give a logpoint a **condition** as well and it logs only when the condition
  holds — and still never stops. An ordinary breakpoint on the same step point as
  a logpoint still stops there. Each line names the method and step point that
  wrote it (`Account>>deposit: @4`, with `[env 1]` when the method is not in
  environment 0) and carries a timestamp, so two logpoints in one run stay
  distinguishable. A message that cannot be evaluated — naming a variable the
  method does not have, say — is reported once in the log and once as a warning,
  and the run **carries on**: a typo in a message is not a reason to hijack a run
  into the debugger. Open the panel from the _Show logpoint output_ link on the
  hover, or **GemStone: Show Logpoint Output**

- **Not honoured: hit counts.** VS Code's _Edit Breakpoint_ accepts one; GemStone
  breakpoints stop, or log, every time the step point is reached regardless, so
  Jasper warns when you set one rather than quietly ignoring it
- **Avoid VS Code's own "Deactivate Breakpoints"** button (the filled-dot icon in
  the Breakpoints panel header). It greys the breakpoints out in the panel, but
  the VS Code API exposes no way for an extension to observe that state — so
  Jasper never hears about it and GemStone keeps stopping on them. Use
  **Disable All Breakpoints** instead, which disarms them in the gem
- **Break on entry by name** — the `+` button in VS Code's Breakpoints panel
  takes a method name instead of a location. Type a selector (`balance`) and
  Jasper finds the implementors, asking which class you meant when there is more
  than one; or qualify it yourself (`Account>>balance`, `Account class>>new`, or a
  frame name copied from the debugger).
  The name is then replaced by an ordinary breakpoint on the method's first step
  point, so it gets a real location, a red dot, and everything else breakpoints
  do — handy for stopping in a method without going to find it first

#### Step points

- **Numbered inline** — step point numbers are drawn as inlay hints, and each is
  clickable to toggle a breakpoint there. `gemstone.stepPoints.display` controls
  when: `debugging` (the default — visible while a debug session runs, out of the
  way otherwise), `always`, or `off`. **Toggle Step Point Numbers** flips them
  without leaving the editor — it's on the right-click menu
- **On hover** — hovering a step point always reports its number and breakpoint
  state, with links to set, clear, enable or disable it, whatever the numbering
  is set to
- Numbers are suppressed while a buffer has unsaved edits, since the stone's
  offsets no longer line up with what you are looking at

#### Breakpoint manager

The **Breakpoints** view in the GemStone sidebar lists what the current session's
gem actually holds, under a heading naming that session — a breakpoint is per-gem
state, so without it a row is a breakpoint in an unnamed stone, and switching the
selected session switches the whole list. Beneath the heading they are grouped by
class and method, with the step point each breakpoint resolved to and what it
waits for: `if …` for a condition, `logs` for a logpoint, `after …` for a
triggered breakpoint, all in full in the row's tooltip. It shows breakpoints Jasper never set, which are
otherwise invisible until execution stops on one. Rows carry an enable checkbox;
clicking one opens the method with the caret on the step point. The view reads
only the selected session's gem — it does not go asking every session you are
logged in to.

### Bookmarks

The **Bookmarks** view, below Breakpoints, keeps the classes, methods and objects you return to often. Wherever you can bookmark something there is a bookmark button: an outline while it isn't bookmarked, filled while it is. Click the outline to add the bookmark, the filled one to remove it. **Add Bookmark** and **Remove Bookmark** are also in the right-click menus of Explorer rows and of method and class definition editors. Click a bookmark to go to it: a class or method in the Explorer (a method opens too), an object in an Inspector. The view lists saved bookmarks in alphabetical order, then, under a **This session** heading, the active session's bookmarked objects, also alphabetically. The **GemStone: Bookmarks** command lists them the same way, to pick one by typing.

1. A class or method bookmark is saved by name, and stays through restarts and reconnects. It opens in whichever session is active, on whatever stone that is, and Jasper says so when the class or method isn't on that stone. With no session, the list still shows, with a note to log in.
2. A class or method row in the GemStone Explorer shows the button while you point at it or select it.
3. A method or class definition tab shows it on its title bar. Each editor group shows the button for its own tab.
4. Each column of an Inspector shows it in its header, beside the OOP, for the object that column shows. An object bookmark is labelled with the object's printString and lasts only until you log out. While it is bookmarked, Jasper's own clean-up never releases the object, and never ends it if it is a process, such as when you close a Debugger on it.

### SUnit Test Runner

The extension integrates with VS Code's native Test Explorer:

- Auto-discovers all `TestCase` subclasses and their `test*` methods
- Run individual tests or entire test classes
- Debug a test, or a whole class, under the GemStone debugger — a debug run omits SUnit's exception handler, so a failing test suspends on a live stack instead of being recorded and discarded
- Pass/fail/error results with failure messages. A failed or errored test's message appears in red on the line of the test method that failed, and the editor scrolls to that line. Once the test passes, the editor stays where you are, but a method opened later opens at the top
- Stop a long-running test: the Testing view's stop button, the ■ that replaces a row's ▶ in the Explorer while it runs, or the Cancel on the progress notification. One press asks the gem to stop at a safe point; a test that keeps going gets the same **Force Stop** notice as Execute It
- Test items link to method source, and a run/status icon appears in the editor gutter beside an open test class or test method
- Run from the GemStone Explorer too: a run button on a test class row (Classes or Hierarchy pane) or a test method row (Methods pane), each showing the outcome of its last run
- Clicking a row in the Testing view opens the code without moving the Explorer; **Reveal in GemStone Explorer** — the tree button on the row, or its context menu — navigates the panes when you want it
- The reverse too: **Reveal in Testing View** on a test class or test method row in the Explorer selects it in the Testing view
- **Clear Test Results** wipes the outcome icons — in the Explorer and in the Testing view both — when a run in progress is hard to see. Right-click a test row in either place, or use the `…` overflow on the Classes / Hierarchy / Methods pane headers, or the Command Palette

### Jupyter Notebooks (Smalltalk and Grail Python)

Jasper registers notebook kernels for `.ipynb` files, in two languages: GemStone Smalltalk and Grail Python. VS Code's built-in notebook support is enough; Microsoft's [Jupyter extension](https://marketplace.visualstudio.com/items?itemName=ms-toolsai.jupyter) is not required. Open any `.ipynb` notebook and pick one from the kernel picker — a notebook whose code cells are all Smalltalk gets **GemStone Smalltalk** as its suggested kernel, and the tutorial and **Open Notebook** select it for you. That is only the default: pick another kernel and the empty cells switch to its language, while cells you have written keep theirs. The kernel label names the session cells run in, and in multiple-session mode **Switch Session** in the notebook's toolbar changes the active session — the same picker as a workspace's session line. In multiple-session mode the picker also lists each logged-in session as its own kernel — **GemStone Smalltalk · Session 3 · …** — which keeps that notebook on Session 3 whatever the active session is, while the default kernel (marked _active_) follows the active session. Either way cells run in a live GemStone session, so notebook code sees — and can modify — the same objects as the GemStone Explorer and Display It. Compile and runtime errors appear as cell error outputs.

**Open Notebook**, next to **Open Workspace** in the **Logins & Sessions** title bar, opens a blank untitled Smalltalk notebook. A notebook running a GemStone kernel, other than the tutorial itself, has **Learn Smalltalk** in its toolbar, which opens the Smalltalk syntax tutorial (also **GemStone: Learn Smalltalk** in the Command Palette).

**GemStone Smalltalk** runs each cell as an independent doit — multi-statement bodies are fine, and the value of the last statement is printed as the cell output. There is no notebook-local variable scope (Smalltalk has no REPL globals concept); state persists the way it does everywhere else in the session, e.g. `UserGlobals at: #x put: ...`, class definitions, and commits.

A Smalltalk cell that calls a method with a breakpoint in it, or runs `self halt`, opens the GemStone Debugger, and the cell waits while you debug. Resume or step to the end and the cell shows its result; close the debugger and the cell says "Stopped.". Other errors are still reported in the cell's output.

**Grail (GemStone Python)** requires [Grail](https://github.com/GemTalk/Grail) (GemStone-Python) in your stone:

- Globals persist across cells (Jupyter REPL semantics): `x = 1` in one cell, `x + 2` in the next. Each notebook gets its own module scope within the session, so two open notebooks don't share variables.
- **GemStone: Reset Grail Notebook Scope** (command palette) clears the active notebook's globals — the equivalent of restarting a kernel.
- Without Grail in the stone, running a cell reports "Grail (GemStone-Python) not detected".

In either language, a cell's own stop button stops it, the same way Cancel stops Execute It. The cell then says "Stopped.", and any cells queued after it don't run. The same goes for a cell the session can't run: busy with another run, logged out, stopped by an administrator, or no longer connected. The cell shows why, and the cells after it don't run. When Jasper knows which run holds the session, a notice also offers to stop it. A cell that keeps going gets the same **Force Stop** notice as the rest of Jasper, and VS Code stays usable while any cell runs.

### Class Sync (File Export)

Jasper keeps a local mirror of a session's classes as read-only `.gs` files in Topaz format. It lives in Jasper's private storage, not in your open folder, so logging in needs no folder open. Files land in `<mirror folder>/{host}/{stone}/{user}/{index}-{dictName}/`; set `gemstone.mirrorFolder` to put them under a folder of your choice. If a second session with the same login is running, in this window or another, it gets its own `{user}_2` folder rather than sharing one. To search source, use **GemStone Search**, which asks the stone directly.

The mirror syncs **incrementally**: Jasper diffs a server-side manifest of per-class hashes against the last sync and re-fetches only what changed, so login/commit/abort stay fast even on a large schema over a slow connection. It's kept across logout (reconnecting re-syncs the difference) and is updated immediately as you edit, so it reflects a change before you commit. A per-login **Sync classes** toggle (on by default) turns the mirror off for slow/remote connections, where server-side search still works.

Exported `.gs` files are **read-only on disk** by default (`chmod 0o444`) — not for editing; disabling `gemstone.classSync.readOnlyMirror` skips the permission changes, roughly halving the filesystem operations per class on slow or network filesystems. Edit methods through the **GemStone Explorer**, which round-trips through the `gemstone://` virtual filesystem and compiles on save. Creating a new `.gs` file under a dictionary directory files in a class template, and deleting one deletes the class in GemStone, but only when `gemstone.mirrorFolder` is inside an open folder: VS Code reports only the file changes made in its own Explorer.

## Claude / MCP Integration

Jasper exposes its GemStone IDE surface to MCP-aware AI clients (Claude Code, Claude Desktop, MCP Inspector, and any other client that speaks the protocol). All tools run against the **currently active session** in the window the user is actually working in — no separate credentials, no per-database subprocesses, no off-host exposure.

Two transports are served in parallel:

| Transport     | Endpoint                      | Used by                                                         |
| ------------- | ----------------------------- | --------------------------------------------------------------- |
| stdio (proxy) | local socket / named pipe     | Claude Code, Claude Desktop                                     |
| HTTPS/SSE     | `https://127.0.0.1:27101/sse` | "Add custom connector" UIs, MCP Inspector, any URL-based client |

Both Claude Code (`~/.claude.json`) and Claude Desktop (`claude_desktop_config.json`) are registered automatically when the extension activates, on macOS, Linux, and Windows. The **MCP Server** view in the GemStone sidebar shows which Jasper window is currently serving requests and which GemStone session it's bound to.

To use the HTTPS/SSE surface from Claude Desktop's "Add custom connector" dialog (or any URL-based client), trust the self-signed cert Jasper generates on first run:

1. Run **`GemStone: Install MCP TLS Certificate`** from the Command Palette.
2. Choose **Run in Terminal** (macOS will prompt for an admin password) or copy the command and run it yourself.
3. Run **`GemStone: Copy MCP Server URL`** and paste it into the connector dialog.

For the full architecture (ownership model, multi-window behavior, tool catalogue, limitations, how to wire up other MCP clients), see **[docs/mcp-server.md](docs/mcp-server.md)**.

The server registers under the name `jasper` (so the name `gemstone` stays free for the separate GemStone-native MCP server); its tools appear to clients as `mcp__jasper__*`. Disable Claude Desktop registration with `jasper.mcp.registerWithClaudeDesktop: false`. Override the HTTPS port per-workspace with `jasper.mcp.httpPort` to run multiple MCP-serving windows simultaneously.

## Language Support

The extension provides language support for three GemStone file formats:

- **Topaz** (`.gs`, `.tpz`) — Topaz command language with 40+ commands (`run`, `doit`, `printit`, `method`, `classmethod`, etc.) and embedded Smalltalk
- **Tonel** (`.st`) — Rowan package manager format with STON metadata headers
- **Smalltalk** — bare Smalltalk for browser documents and scratch files

All formats include:

- Syntax highlighting (TextMate grammars)
- Semantic token highlighting (LSP)
- Hover documentation
- Autocompletion (turn it off with `gemstone.autoCompletion.enabled`)
- Go to Definition and Find References
- Document and workspace symbols
- Code formatting with configurable options
- Diagnostics
- Code folding

The Smalltalk formatter has eleven knobs under `gemstoneSmalltalk.formatter.*` (spacing, line wrapping, continuation indent, etc.). The VS Code Settings UI shows every option live; the full reference is in **[docs/formatter.md](docs/formatter.md)**.

## Settings

| Setting                                | Default                | Description                                                                                                                                                                                        |
| -------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gemstone.rootPath`                    | `~/Documents/GemStone` | Folder on this computer: not on the server, and on Windows not inside WSL. Holds GemStone installations, databases and the files a login downloads; left empty, it means the default               |
| `gemstone.gciLibraries`                | `{}`                   | Map of GemStone versions to GCI library paths                                                                                                                                                      |
| `gemstone.mirrorFolder`                | `""`                   | Folder for the class mirror; empty uses Jasper's private storage                                                                                                                                   |
| `gemstone.classSync.readOnlyMirror`    | true                   | Write exported `.gs` mirror files as read-only; turn off to speed up syncing on slow or network filesystems                                                                                        |
| `gemstone.displayItMode`               | `overlay`              | How Display It shows its result: `overlay` (non-destructive annotation) or `insert` (into the document)                                                                                            |
| `gemstone.autoCompletion.enabled`      | true                   | Offer autocomplete suggestions in GemStone editors; turn off to stop them, VS Code's word suggestions there, and the stone queries behind them                                                     |
| `gemstone.workspace.helpText`          | true                   | Start each new workspace with the chords and two sample expressions; turn off to open it empty                                                                                                     |
| `gemstone.maxEnvironment`              | 0                      | Method environments to display in browser                                                                                                                                                          |
| `gemstone.inspector.preferred`         | `basic`                | Which Inspector **Inspect It** opens: `basic` (the tabbed Inspector everywhere, whatever the session has installed), or `auto` for the Enhanced Inspector where the session has its server support |
| `gemstone.inspector.loadAllPageLimit`  | 50                     | Pages one **Load all** click reads in the Inspector before stopping (a page is 100 rows, 400 bytes on the Bytes tab), so the default reads 5,000 rows a click                                      |
| `gemstone.serverSupport.autoInstall`   | `ask`                  | What to do when a stone lacks the optional server-side support (Enhanced Inspector, refactoring engine, regex support): `ask`, `always`, or `never`                                                |
| `gemstone.sessionMode`                 | `single`               | Concurrent sessions allowed: `single` (default) or `multiple` (beta — reveals the Sessions panel)                                                                                                  |
| `jasper.assistant.claudePath`          | `""`                   | The Claude Code program the Jasper Assistant runs; empty looks on the PATH, in the usual install folders, asks the login shell, then tries the Claude Code VS Code extension                       |
| `jasper.assistant.restoreAfterRestart` | true                   | Bring the Jasper Assistant back, with its conversation, when VS Code restarts with it open; kept until **Clear**                                                                                   |
| `jasper.mcp.httpPort`                  | 27101                  | Port on 127.0.0.1 where Jasper serves the MCP HTTPS/SSE surface                                                                                                                                    |
| `jasper.mcp.registerWithClaudeDesktop` | true                   | Auto-register the jasper MCP server in Claude Desktop's global config                                                                                                                              |
| `jasper.mcp.warnWhenClaudeDesktopConfigUnreadable` | true | Warn at each start when Claude Desktop's settings file can't be read and Jasper left it alone; **Don't Warn Again** turns this off |

## Privacy

Jasper sends a minimal usage event, governed by VS Code's
`telemetry.telemetryLevel` setting. See [USAGE_DATA.md](USAGE_DATA.md) for
what is and isn't collected.

## GCI Library

The extension communicates with GemStone databases using the GemStone C Interface (GCI) thread-safe library (`libgcits`), loaded at runtime via [koffi](https://koffi.dev/). The library path is resolved in this order:

1. **Configured** per-version in the `gemstone.gciLibraries` setting (Jasper fills this in when you browse to a library; downloaded files and a suggested library are found by steps 2 and 3 instead). If the saved file is gone or is for another platform, the login stops and asks: use the library Jasper found by the steps below, browse to one, download the files, or open the setting to fix the entry
2. **Bundled** with the extension, on Windows
3. **Auto-detected** from a full install of the login's GemStone version (macOS/Linux), then from the files downloaded for that version (the Windows client, or `GemStoneClientLibs`)
4. **Prompted** — on every platform you are offered the download, or can browse to the library manually

The Windows client distribution exports a subset of the full GCI interface — non-blocking login and debug-attach functions are not available, but all standard session operations work normally.

## Documentation

| Topic                                                                       | Where                                                                                              |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Windows / WSL networking, hosts file, NetLDI port naming                    | [docs/windows-wsl.md](docs/windows-wsl.md)                                                         |
| MCP server architecture, ownership model, client registration, tool catalog | [docs/mcp-server.md](docs/mcp-server.md)                                                           |
| Smalltalk formatter reference (all options)                                 | [docs/formatter.md](docs/formatter.md)                                                             |
| Why the System Browser is frozen and the Explorer gets new work             | [docs/explanation/system-browser-and-explorer.md](docs/explanation/system-browser-and-explorer.md) |
| Building, testing, integration test environment setup, releasing            | [CONTRIBUTING.md](CONTRIBUTING.md)                                                                 |

## License

MIT
