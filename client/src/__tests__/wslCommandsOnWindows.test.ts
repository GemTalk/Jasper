import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getWslInfo, wslExec, wslExecSync } from '../wslBridge';
import { shellQuote } from '../shellQuote';

/**
 * Values Jasper hands to WSL on a real Windows machine, through the real
 * wsl.exe: the CI Windows legs provision a distro (setup-gemstone-in-windows).
 * Each value carries what cmd.exe acts on (`"`, `&`, `|`, `%NAME%`) and what
 * sh acts on (`'`, `$(…)`, a backquote), plus a trailing backslash, which the
 * Windows argument quoting has to double before a closing `"`.
 */
const onWindowsWithWsl = process.platform === 'win32' && getWslInfo().available;

describe.runIf(onWindowsWithWsl)('values handed to WSL on Windows arrive unchanged', () => {
  const id = `${process.pid}-${Date.now()}`;
  // A folder name can't hold a `/`, so the commands planted in it reach their
  // marker by `cd` to the home folder rather than by a full path.
  const wslMarkerName = `jasper-ran-${id}`;
  let winMarker: string;
  let value: string;
  let wslDir: string;

  beforeEach(() => {
    winMarker = path.join(os.tmpdir(), `jasper-ran-${id}`);
    const runs = `$(cd; touch ${wslMarkerName}) \`cd; touch ${wslMarkerName}\` & echo x > "${winMarker}" | ver`;
    value = `gs "it's" %USERPROFILE% ${runs} \\`;
    wslDir = `/tmp/jasper-quoting-${id}/${value}`;
  });

  afterEach(() => {
    wslExecSync(`rm -rf ${shellQuote(`/tmp/jasper-quoting-${id}`)} "$HOME"/${wslMarkerName}`);
    fs.rmSync(winMarker, { force: true });
  });

  function nothingElseRan(): void {
    expect(wslExecSync(`test -e "$HOME"/${wslMarkerName} && echo ran || echo clean`).trim()).toBe(
      'clean',
    );
    expect(fs.existsSync(winMarker)).toBe(false);
  }

  it('an environment value reaches the command as given, and nothing in it runs', async () => {
    const script = `printf '%s' "$JASPER_PROBE"`;
    expect(wslExecSync(script, { JASPER_PROBE: value })).toBe(value);
    expect(await wslExec(script, { JASPER_PROBE: value })).toBe(value);
    nothingElseRan();
  });

  it('a folder named in a command is made and found under its exact name, and nothing in it runs', async () => {
    wslExecSync(`mkdir -p ${shellQuote(wslDir)}`);
    const parent = path.posix.dirname(wslDir);
    expect(wslExecSync(`ls -A ${shellQuote(parent)}`).trim()).toBe(path.posix.basename(wslDir));
    expect(await wslExec(`test -d ${shellQuote(wslDir)} && echo yes`)).toBe('yes\n');
    nothingElseRan();
  });
});
