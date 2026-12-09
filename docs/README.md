# Documentation index

New docs are organized by [Diátaxis](https://diataxis.fr/) category — `how-to/` for a specific task, `explanation/` for background and rationale, `reference/` for lookup. Older docs still sit unclassified at the top level of `docs/`; move one into a category when you next touch it.

## How-to guides

- [Adding a dependency with an install script](how-to/add-a-dependency-with-install-scripts.md) — the `strict-allow-scripts` bootstrap sequence when a new dependency has a `pre`/`post`/`install` script.
- [Using `overrides` in root `package.json`](how-to/npm-overrides.md) — an override may only narrow; violating that silently breaks packaging.
- [Raising the VS Code / Node version floor](how-to/raising-the-version-floor.md) — the coordinated set of files that must move together.
- [Publishing a release](how-to/publishing-a-release.md) — the maintainer-only release PR and the `Release` workflow that publishes it, plus the two registry tokens and why a success message is not yet a live release.
- [Consulting the official GemStone manuals](how-to/consulting-the-gemstone-manuals.md) — the optional `npm run docs:fetch` download, and how the agent uses it.
- [Filing a class out and in as Tonel](how-to/tonel-file-out-and-in.md) — the `.st` one-class-per-file format, what it needs (3.7.5+ on a rowan3 extent), and how a Jasper file differs from a Rowan one.
- [Diagnosing Windows GCI crashes in CI](how-to/diagnosing-windows-gci-crashes.md) — hit a generic `[vitest-pool]: Worker forks emitted error` on Windows health-check? Find the real native stack trace in the `gci-crash-dumps-*` artifact.

## Explanation

- [npm supply-chain threat model](explanation/npm-supply-chain-threat-model.md) — the install-time execution threat these controls defend against, and why each is shaped the way it is.
- [Enhanced Inspector support](explanation/enhanced-inspector.md) — why the payload is vendored and dictionary-isolated, why file order and the 3.7.5 version gate are load-bearing, and how the legacy-`Published` migration is scoped.
- [Why there are two browsers, and which one gets the work](explanation/system-browser-and-explorer.md) — the System Browser is frozen, the Explorer is where new features land; why "frozen" rather than deprecated or maintained, and the one gap still browser-only.
- [The four kinds of tests](explanation/test-tiers.md) — unit, integration, GCI, and acceptance: what each proves, what it needs, and the names that mislead.
- [Integration test isolation](explanation/integration-test-isolation.md) — why transaction-abort is the isolation mechanism for `useIntegrationTest`, and why the commit guard is armed per-session and irreversible.
- [Auto-commit](explanation/auto-commit.md) — where the commit hook goes and why not at the GCI round trip or the refactoring apply; why a committed change is still undoable but no longer abortable.
- [Why CI is shaped the way it is](explanation/ci-pipeline.md) — what the matrix covers, why packaging and the secret scan run on every PR, why runner concurrency, not minutes, is the constraint, and why the skipped-tests report doesn't fail yet.
- [Non-blocking GemStone calls](explanation/non-blocking-gemstone-calls.md): why GCI calls are moving off the extension host thread, the rules that keep async GCI code safe, what has moved, what is left, and where the GCI layers are headed.
- [Non-blocking progress since the hand-off](explanation/non-blocking-progress.md): what has moved since the hand-off above, and which of its remaining-work items have started.
- [GCI cross-version compatibility](explanation/gci-version-compatibility.md) — how Jasper stays loadable across every supported GemStone release and platform: the vendored headers, the registry generated from them, and which tool catches which mistake.

## Reference

- [npm supply-chain controls](reference/supply-chain-controls.md) — this repo's `.npmrc` keys, `allowScripts` verdicts, CI-only checks, and sunset conditions.
- [Integration test harness](reference/integration-test-harness.md) — the `useIntegrationTest` `GciTestContext`, hook order, and the commit invariant.
- [Telemetry events](reference/telemetry.md) — every event Jasper sends, its properties and measures, and a sample query over the data.
- [What Jasper's symbols mean](reference/symbols.md): every symbol, colour and text style Jasper draws, view by view: the list the Symbol Guide panel shows, with its icons described in words. Generated from `client/src/symbolGuide/symbolGuide.ts` by `npm run generate:symbol-guide`.
- [Transaction modes](reference/transaction-modes.md) — what `autoBegin` / `manualBegin` / `transactionless` each cost, what actually decides whether Commit works, and how Jasper survives SigAbort without a polling thread.
