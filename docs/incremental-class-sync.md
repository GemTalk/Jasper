# Incremental class sync (the class mirror)

## Why

The class mirror is a local, read-only-by-default copy of a session's classes as
Topaz file-out (`.gs`) files, which the System Browser opens for class-level
navigation. It lives in Jasper's private storage (or `gemstone.mirrorFolder`),
not in the open workspace folder, so VS Code's Find in Files does not search it;
GemStone Search asks the stone directly. (Editing still goes through the
`gemstone://` virtual filesystem, which compiles on save.)

The original implementation filed out **one class per GCI round trip**. That is
fine on a fast local connection but catastrophic on a slow/remote one: the cost
is `round-trip-latency × class-count`. A customer with ~5500 classes on a slow
link saw multi-minute syncs (≈ `5500 × ~40 ms`). The same full re-export ran on
**every login, commit, and abort**.

Measured on a live 1266-class image: 1266 classes, 11 MB of total file-out,
manifest build (file-out + md5 of every class) **448 ms** of server CPU.
Extrapolated to 5500 classes: ~48 MB content, ~330 KB manifest.
The bottleneck was never the data volume — it was the per-class round trips.

The manifest then cost the same on every commit and abort. Most of it was not the
methods but `definition`, which each file-out starts with: its `inDictionary:`
and pool names each search the whole symbol list, so the cost grew with
classes × globals, faster than the image. The manifest now builds a fingerprint
instead (below): on a 1,749-class 3.7.5 image, about 110 ms instead of 470 ms;
on a 593-class 3.6.2 image, 70 ms instead of 155 ms; with 10,000 empty classes
added to the 3.7.5 image (11,749 in all), 0.3 s instead of 10.7 s, and at 21,749
classes, 0.6 s instead of 43 s
([#1149](https://github.com/GemTalk/Jasper/issues/1149)).

## How

A **manifest + delta** sync (`client/src/sync/`, orchestrated by
`ExportManager`):

1. **Manifest** — one server-built payload listing every dictionary and a
   fingerprint of each class. Built in the user's session, so it reflects that
   session's view (including its own uncommitted edits). The fingerprint is the
   md5 of what a file-out is made of, without building the file-out: the class,
   each method's source and category, the class's traits, and the parts of the
   class definition, its dictionary and pool names found in one pass over the
   symbol list for all classes. Methods are summarised by their source, not
   their object ids: a stone rebuilt or restored from the same extent can give
   an edited method the id the old one had. It changes
   whenever the file-out would, and is the same from any session that sees the
   same classes. A class that overrides a file-out hook (`fileOutPreClassOn:`
   and the like) is fingerprinted from its real file-out instead.
   `classSyncFingerprint.integration.test.ts` makes each kind of change to a
   class and checks that a changed file-out always changes the fingerprint.
2. **Diff** — the manifest is compared against persisted state
   (`<root>/.manifest.json`). Only changed/new classes are fetched; vanished
   classes are deleted. Entries are keyed by `(dictIndex, dictName, className)`,
   so dictionary **reorders and renames self-correct** (old keys pruned, new
   ones fetched).
3. **Delta fetch** — changed classes are fetched in batches through a chunked
   **transport**: the server builds the payload once and either returns it
   inline (one round trip) or streams it by code-point offset. This collapses
   ~5500 round trips into a handful.

Result: first sync is bandwidth-bound (one ~48 MB transfer) instead of
latency-bound; reconnects/commits transfer only the ~330 KB manifest plus the
classes that actually changed.

### Transport details

- One primitive (`fetchBlob`) used for both the manifest and content. Server
  stashes large payloads in `SessionTemps` and serves code-point slices;
  small payloads come back in the prepare call with nothing stored to release.
  Each prepare first drops a payload that a stopped transfer left stored.
- Slicing happens on **code-point** boundaries, and each chunk is then
  `encodeAsUTF8`'d server-side so the GCI wrapper's UTF-8 decode is always
  correct. This last part is essential: a file-out containing any non-ASCII
  character is a wide (`Unicode16`) GemStone string whose raw bytes are _not_
  UTF-8, so returning it directly corrupts the decode and desyncs the parser
  (it silently dropped such classes before this was fixed). Content records are
  **length-framed** (header line + N code points), never delimiter-scanned, so
  Topaz `% ! \n \t` in bodies are safe. A class larger than a chunk (e.g.
  `Object` ≈ 220 KB) simply spans chunks. This also fixes a latent truncation
  bug: the old single-fetch path silently cut off any class whose file-out
  exceeded the 256 KB result cap.
- `browserQueries.executeFetchStringWithLimitAsync` fetches each chunk in one
  call, into a buffer of the size the caller chooses, without blocking the
  extension host while the stone builds it. A chunk longer than the buffer is
  an error, never cut short.
- **Self-audit + timing.** Each payload carries a count header (`S`/`N` lines)
  so the client can verify it received every class it asked for and that the
  framing parsed cleanly — any shortfall is surfaced as a warning with the
  missing names, never dropped silently. Each server response is also prefixed
  with its build time (`Time millisecondsElapsedTime:`); combined with the
  client wall-clock, the "GemStone Class Sync" output attributes a slow sync to
  the server (build) vs the network (net ≈ wall − server) vs the local disk,
  whose write/delete time is measured outside the request wall-clock and
  reported separately (`disk Nms (write Nms, delete Nms)`).

### Lifecycle and layout

- Path: `<mirror folder>/{host}/{stone}/{user}/{index}-{dictName}/{Class}.gs`,
  keyed by connection target and **kept across logout** (re-synced incrementally
  next login). The mirror folder is `gemstone.mirrorFolder`, or Jasper's private
  storage when that is empty; the open workspace folder is not used. A second
  live session with the same login — in this window or another — gets
  `{user}_2` (then `_3`, …), so two sessions never write one mirror. A
  `.jasper-owner.json` in each folder names the process holding it and when its
  machine last started; a record from a process that has exited, or from before
  a reboot (when its process number may since have gone to another program), is
  taken over. A record from another machine (a shared home over NFS) is never
  taken over, because its process can't be probed; a machine whose name changes,
  as a Mac's can between networks, looks like another machine. Spare `_N`
  folders are not cleaned up: each holds a full copy. Only syncs claim a folder;
  looking one up never touches the disk. Changing `gemstone.mirrorFolder` moves
  live sessions and syncs them into the new folder straight away.
- Foreground, **cancellable** progress. Every request is made without blocking
  the extension host, and Cancel stops the one running on the stone. Reading a
  chunk back still blocks briefly. While a sync runs, other calls on the session
  wait for it as for a document read, then are refused as busy. When a call of
  the user's holds the session at one of the sync's requests, the sync sends
  nothing, ends without a message and runs again once the session is free; a
  single class's update after a save does the same. A cancelled sync leaves a
  consistent partial mirror that the next sync completes (state is persisted to
  reflect exactly what's on disk).
- Per-login **`sync_classes`** flag (checkbox in the login editor, defaults on).
  Turn it off for slow/remote connections; server-side search still works.
- Mirror files are written read-only (`chmod 0o444`) by default so they aren't
  edited directly. The **`gemstone.classSync.readOnlyMirror`** setting (default
  `true`) turns that off, which roughly halves the filesystem operations per
  class — a noticeable win on slow or network filesystems.
- Per-sync size/round-trip/timing is logged to the **"GemStone Class Sync"**
  output channel for tuning.

### Tuning knobs (`client/src/sync/syncProtocol.ts`)

- `SYNC_CHUNK_CHARS` (4 M) — code points per transport chunk. Bigger ⇒ fewer
  round trips (latency win) but a larger client buffer and a longer per-chunk
  event-loop stall on slow links.
- `SYNC_REFS_PER_BATCH` (400) — classes per content build (keeps the generated
  literal modest, each batch near one chunk).

## Keeping the mirror in step with mutations

Every code mutation now updates the mirror immediately, so it reflects a change
without waiting for the next commit/abort. `ExportManager` exposes three
targeted operations, all of which update the persisted `.manifest.json` state:

- `syncClass(session, dictName, className)` — re-file-out one class (resolving its
  dictionary index by name server-side, one round trip). Used for a method save,
  delete, recategorize, or class-comment/definition edit.
- `removeClassFile(session, dictIndex, dictName, className)` — drop a deleted/moved
  class's file and hash (index known by the caller, no round trip).
- `scheduleRefresh(session)` — debounced full re-sync for structural changes
  (dictionary add/remove/reorder, file-in) where indices shift and the manifest
  diff is the simplest correct reconciliation.

Wiring: `gemstoneFileSystemProvider.writeFile` (editor save → `syncClass`, or
`scheduleRefresh` for a brand-new class whose name isn't in the URI); the System
Browser context-menu/drag-drop handlers (delete class → `removeClassFile`; method
delete/recategorize/category-rename → `syncClass`; class move → remove+sync; dict
add/remove/reorder → `scheduleRefresh`, replacing the old raw `mkdir`/`rmSync`);
and `fileInManager` (file-in/dict-delete → `scheduleRefresh`, class-delete →
`removeClassFile`). The single-class hash equals the manifest's, so a follow-up
sync sees the class as unchanged and skips it. MCP mutations run in a separate
session and still reconcile on the IDE session's next sync.

## Deferred / follow-ups

- **Server-side change tracking.** The manifest still fingerprints every class
  each sync (server CPU, O(classes)). A GemStone "what changed since commit N"
  primitive would make refresh O(changes). Not available today.
