// Launches pinned VS Code with the probe extension (entry.mjs), screenshots the native save
// dialog, presses Return (Save, folder unchanged), then screenshots the result. Artifacts go to $PROBE_OUT.
import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import { spawn, execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const out = path.resolve(process.env.PROBE_OUT ?? 'probe-out');
fs.mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (file, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    if (fs.existsSync(file)) return true;
  }
  return false;
};
const shot = (name) => {
  try {
    execFileSync('screencapture', ['-x', path.join(out, name)]);
  } catch (e) {
    console.log(`screencapture ${name} failed: ${e.message}`);
  }
};

const cli = await downloadAndUnzipVSCode('1.129.1');
const appRoot = cli.slice(0, cli.indexOf('.app/') + '.app'.length);
const electron = path.join(appRoot, 'Contents', 'MacOS', 'Electron');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-1122-'));
const folder = path.join(tmp, 'project');
fs.mkdirSync(folder);

const code = spawn(
  electron,
  [
    `--extensionDevelopmentPath=${path.resolve('extension')}`,
    `--user-data-dir=${path.join(tmp, 'user')}`,
    `--extensions-dir=${path.join(tmp, 'ext')}`,
    '--disable-workspace-trust',
    '--skip-welcome',
    '--skip-release-notes',
    '--new-window',
    folder,
  ],
  { env: { ...process.env, PROBE_OUT: out }, stdio: 'inherit' },
);

let failed = false;
if (!(await waitFor(path.join(out, 'dialog-opening'), 120_000))) {
  console.log('The probe never reached the save dialog.');
  failed = true;
} else {
  await sleep(4000);
  shot('1-save-dialog.png');
  try {
    execFileSync('osascript', [
      '-e',
      'tell application "System Events" to set frontmost of (first process whose unix id is ' +
        code.pid +
        ') to true',
      '-e',
      'delay 1',
      '-e',
      'tell application "System Events" to keystroke return',
    ]);
  } catch (e) {
    console.log(`Pressing Return failed: ${e.message}`);
  }
  if (await waitFor(path.join(out, 'result.json'), 30_000)) {
    await sleep(2000);
    shot('2-after-save.png');
    console.log(fs.readFileSync(path.join(out, 'result.json'), 'utf8'));
    const result = JSON.parse(fs.readFileSync(path.join(out, 'result.json'), 'utf8'));
    if (!result.saved) {
      console.log('The chart was not saved.');
      failed = true;
    }
  } else {
    shot('2-no-result.png');
    console.log('No result: Return did not reach the dialog.');
    failed = true;
  }
}
code.kill();
process.exit(failed ? 1 : 0);
