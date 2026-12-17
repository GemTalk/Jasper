# Set up a database, or use one you have

Jasper works with a running **stone** — a GemStone/S 64 database process. Either
use one you already have, or let Quick Setup make one on this machine.

## Already have a stone?

If a stone is already running, on this machine or another one, you don't need to
install anything: skip this step and go to [Connect to a stone](command:gemstone.openWalkthrough?%22connect%22), which walks you
through adding a login for it. Jasper offers to fetch the few client files a login
needs the first time you connect.

On Windows this is all you need: WSL is only for running a database on this
machine.

## New to GemStone? Quick Setup

**Quick Setup** makes a database on this machine in one step:

1. Downloads a GemStone/S 64 version (you choose which).
2. Creates a database from it.
3. Starts the stone and its NetLDI.
4. Adds a **DataCurator** login so you can connect right away.

Click **Quick Setup** to begin. When it finishes, click **Connect** on its
message and you're in. On macOS and Linux, if shared memory is too small for a
stone, Quick Setup first offers to run a setup script, which opens a terminal and
asks for your password.

On Windows, a database on this machine runs in WSL2, so install WSL first.

## Your databases, in one place

The **Databases & Versions** page shows everything Quick Setup made, and is where you
come back to look after it. Open it from the **Databases** view in the GemStone
sidebar: click its **Manage Databases & Versions** button (the tools icon).

- **Databases** — start and stop each stone and its NetLDI, see who is logged in,
  open its logs and config files, and make or restore backups.
- **Versions** — the GemStone versions on this machine. **Install Version…** adds
  a full server; **Download Client Libraries…** fetches just what a login needs to
  reach a stone on another machine.

## Prefer to do it by hand?

Quick Setup just automates what that page does:

1. Under **Versions**, **Install Version…**.
2. Under **Databases**, **New Database…** fills in a form against an installed
   version. Creating a database also adds a **DataCurator** login for it, just as
   Quick Setup does.
3. **Start** the new database, which starts its stone and NetLDI.

Either way, once a stone is running, continue to [Connect to a stone](command:gemstone.openWalkthrough?%22connect%22).
