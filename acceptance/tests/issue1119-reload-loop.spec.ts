import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Page } from '@playwright/test';
import { test, expect } from '../helpers/vscode';
import { readTestStone } from '../helpers/testStone';

const stone = readTestStone();
const OUT = process.env.REPRO_OUT ?? os.tmpdir();
const TAG = process.env.REPRO_TAG ?? 'run';
const WATCH_MS = Number(process.env.REPRO_WATCH_MS ?? 150_000);

/** The newest "GemStone GCI" output log VS Code wrote for this run. */
function gciLogText(): string {
  const roots = fs
    .readdirSync(os.tmpdir())
    .filter((n) => n.startsWith('jasper-acceptance-'))
    .map((n) => path.join(os.tmpdir(), n))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.includes('GemStone GCI')) found.push(p);
    }
  };
  walk(path.join(roots[0], 'user-data', 'logs'));
  return found.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
}

test.describe('issue 1119: the customer session, with and without the reload loop', () => {
  test.skip(!stone, 'no test stone');
  test.use({
    workspaceFixture: 'issue1119',
    workspaceSettings: {
      'gemstone.rootPath': stone?.globalDir,
      'gemstone.gciLibraries': stone ? { [stone.version]: stone.gciLibraryPath } : {},
    },
    userSettings: {
      'gemstone.logins': stone
        ? [
            {
              version: stone.version,
              gem_host: stone.host,
              stone: stone.stone,
              gs_user: stone.user,
              gs_password: stone.password,
              netldi: stone.netldi,
            },
          ]
        : [],
    },
  });

  test('records what happens', async ({ window }) => {
    test.setTimeout(1_200_000);
    const notes: string[] = [];
    const note = (m: string) => {
      notes.push(`${new Date().toLocaleTimeString('en-US', { hour12: false })} ${m}`);
      fs.writeFileSync(path.join(OUT, `issue1119-${TAG}.txt`), notes.join('\n'));
      fs.writeFileSync(path.join(OUT, `issue1119-${TAG}-gci.log`), gciLogText());
    };
    const shot = (name: string) =>
      window.screenshot({ path: path.join(OUT, `issue1119-${TAG}-${name}.png`) });

    await window.getByRole('tab', { name: /GemStone/ }).click();
    const sidebar = window.locator('.sidebar');
    const loginRow = sidebar.getByRole('treeitem', { name: /DataCurator on/ });
    await loginRow.hover();
    await loginRow.getByRole('button', { name: 'Login', exact: true }).click();
    await expect(sidebar.getByText(/Session \d+/)).toBeVisible({ timeout: 45_000 });
    await window
      .getByRole('button', { name: 'Not Now', exact: true })
      .click({ timeout: 15_000 })
      .catch(() => {});
    await window.waitForTimeout(1000);
    await window.keyboard.press('Control+P');
    const quickOpen = window.getByRole('textbox', { name: /Search files by name/ });
    await expect(quickOpen).toBeVisible();
    await quickOpen.fill('scratch.gst');
    await window
      .getByRole('option', { name: /scratch\.gst/ })
      .first()
      .click();
    const line = (text: string) =>
      window.locator('.monaco-editor .view-line', { hasText: text }).first();
    await expect(line('1 to: 60')).toBeVisible({ timeout: 20_000 });

    async function onLine(text: string, chord: 'E' | 'D'): Promise<void> {
      await line(text).click();
      await window.keyboard.press('Home');
      await window.keyboard.press('Shift+End');
      await window.keyboard.press('Control+K');
      await window.keyboard.press(chord);
    }
    const bump = () => onLine('#N1119 put:', 'E');

    async function phase(label: string, page: Page): Promise<void> {
      note(`== ${label}: 3 Execute Its of the counter`);
      for (let i = 0; i < 3; i++) {
        await bump();
        await page.waitForTimeout(1000);
      }
      note(`${label}: start the 6 s Transcript loop`);
      await onLine('1 to: 60', 'E');
      await page.waitForTimeout(800);
      note(`${label}: 2 Execute Its during the run (expected refused)`);
      for (let i = 0; i < 2; i++) {
        await bump();
        await page.waitForTimeout(400);
      }
      const cancel = page.locator('.notifications-toasts').getByRole('button', { name: 'Cancel' });
      await cancel
        .first()
        .click({ timeout: 10_000 })
        .then(
          () => note(`${label}: pressed Cancel on the progress notification`),
          () => note(`${label}: no Cancel button found`),
        );
      const debug = page.getByRole('button', { name: 'Debug', exact: true });
      await debug.click({ timeout: 10_000 }).then(
        () => note(`${label}: chose Debug on the error prompt`),
        () => note(`${label}: no Debug prompt`),
      );
      await page.waitForTimeout(3000);
      await shot(`${label}-debugger`);
      await page.keyboard.press('Control+Shift+P');
      await page.keyboard.type('View: Close Editor');
      await page.waitForTimeout(500);
      await page.keyboard.press('Enter');
      note(`${label}: closed the debugger`);
      await page.waitForTimeout(1000);
      await shot(`${label}-closed`);

      const until = Date.now() + WATCH_MS;
      let n = 0;
      while (Date.now() < until) {
        await bump();
        n++;
        await page.waitForTimeout(10_000);
      }
      note(`${label}: ${n} Execute Its while watching`);
      await onLine('[0]) printString', 'D');
      await page.waitForTimeout(2000);
      await shot(`${label}-counter`);
      await page.keyboard.press('Escape');
      note(`${label}: displayed the counter (see screenshot)`);
    }

    await phase('baseline', window);

    note('Ctrl+hover over OrderedCollection');
    await window.keyboard.down('Control');
    await line('OrderedCollection new')
      .locator('span', { hasText: 'OrderedCollection' })
      .first()
      .hover();
    await window.waitForTimeout(3000);
    await window.keyboard.up('Control');
    await window.mouse.move(5, 500);
    await window.waitForTimeout(2000);

    await phase('loop', window);
    note('done');
  });
});
