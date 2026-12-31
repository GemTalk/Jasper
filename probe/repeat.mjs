// Probe #1197 (not for merge): run rootPathOnWindows.test.ts `runs` times under a chosen load, report times.
import { spawn, spawnSync } from 'child_process'; import fs from 'fs'; import path from 'path';
const [runs, load, count] = [Number(process.argv[2]), process.argv[3], Number(process.argv[4] ?? 0)];
const out = path.resolve(process.env.RUNNER_TEMP ?? '.', `probe-${load}-${count}.jsonl`); fs.rmSync(out, { force: true });
const loaders = {
  none: () => null,
  cpu: () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }),
  wslcpu: () => spawn('wsl.exe', ['-e', 'sh', '-c', 'while :; do :; done'], { stdio: 'ignore' }),
  wslspawn: () => spawn(process.execPath, ['-e', "const c=require('child_process');for(;;)c.spawnSync('wsl.exe',['-e','true'])"], { stdio: 'ignore' }),
  disk: () => spawn(process.execPath, ['probe/load.mjs'], { stdio: 'ignore' }),
};
const kids = Array.from({ length: count }, loaders[load]).filter(Boolean);
await new Promise((r) => setTimeout(r, 3000));
let failedRuns = 0;
for (let i = 0; i < runs; i++) {
  const r = spawnSync(process.execPath, ['../node_modules/vitest/vitest.mjs', 'run', '--project', 'default', 'src/__tests__/rootPathOnWindows.test.ts'],
    { cwd: 'client', encoding: 'utf-8', env: { ...process.env, PROBE1197_OUT: out, PROBE1197_RUN: String(i) } });
  if (r.status !== 0) { failedRuns++; console.log(`RUN ${i} FAILED\n` + (r.stdout + r.stderr).split('\n').filter((l) => /FAIL|×|Error|timed out/.test(l)).slice(0, 20).join('\n')); }
}
kids.forEach((k) => k.kill());
if (load === 'wslcpu') spawnSync('wsl.exe', ['-e', 'sh', '-c', 'pkill -f "while :"']);
const recs = fs.existsSync(out) ? fs.readFileSync(out, 'utf-8').trim().split('\n').map((l) => JSON.parse(l.slice('PROBE1197 '.length))) : [];
const q = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))];
const byTest = {}; const wsl = [];
for (const r of recs) { (byTest[r.test] ??= []).push(r.fnMs); for (const [cmd, ms] of r.calls) if (cmd.includes('wsl.exe')) wsl.push(ms); }
for (const [t, a] of Object.entries(byTest)) { a.sort((x, y) => x - y); console.log('TEST', JSON.stringify({ t: t.slice(0, 70), n: a.length, med: q(a, 0.5), p95: q(a, 0.95), max: a.at(-1), over5s: a.filter((x) => x > 5000).length })); }
wsl.sort((x, y) => x - y); console.log('WSLCALL', JSON.stringify({ n: wsl.length, med: q(wsl, 0.5), p90: q(wsl, 0.9), p99: q(wsl, 0.99), max: wsl.at(-1) }));
const dm = recs.filter((r) => r.test.includes('drive mount')).sort((a, b) => b.fnMs - a.fnMs);
for (const r of dm.slice(0, 3)) console.log('SLOWEST', JSON.stringify(r));
console.log(`RESULT load=${load}x${count} runs=${runs} failedRuns=${failedRuns} records=${recs.length}`);
