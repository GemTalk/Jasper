// Repeats Jasper's own wsl.exe call (wslExecSync on Windows) and checks every answer.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const [, , worker, minutes, traced] = process.argv;
const end = Date.now() + Number(minutes) * 60_000;
const ran = `/tmp/p/ran-${worker}`;
const wsl = (cmd) => execFileSync('wsl.exe', ['-e', 'env', 'sh', '-c', cmd], { encoding: 'utf-8' });
const mark = (id) => `echo "${id} $$ $PPID" >> ${ran}; `;
const modes = {
  // the failing test's command, and the same one for a missing folder
  text: { cmd: `test -d '/tmp/p/root/locks' && echo yes`, status: 0, out: 'yes\n' },
  textMissing: { cmd: `test -d '/tmp/p/root/nope' && echo yes`, status: 1, out: '' },
  // asking by exit code only
  codeThere: { cmd: `test -d '/tmp/p/root/locks'`, status: 0, out: '' },
  codeMissing: { cmd: `test -d '/tmp/p/root/nope'`, status: 1, out: '' },
  exit7: { cmd: `echo yes; exit 7`, status: 7, out: 'yes\n' },
  // output, then 50 ms before the command ends
  lingers: { cmd: `echo yes; sleep 0.05`, status: 0, out: 'yes\n' },
};
const others = Object.keys(modes).filter((m) => m !== 'text');
const tally = {};
const hits = [];
for (let i = 0; Date.now() < end; i++) {
  const name = i % 2 === 0 ? 'text' : others[((i - 1) / 2) % others.length];
  const m = modes[name];
  const id = `w${worker}-${i}`;
  const t = (tally[name] ??= { runs: 0, wrongOutput: 0, wrongStatus: 0 });
  const started = Date.now();
  let status = 0, out = '', err = '', code;
  try { out = wsl(mark(id) + m.cmd); }
  catch (e) { status = e.status; out = String(e.stdout ?? ''); err = String(e.stderr ?? ''); code = e.code; }
  t.runs++;
  const badStatus = status !== m.status, badOut = out !== m.out;
  if (badStatus) t.wrongStatus++;
  if (badOut) t.wrongOutput++;
  if (badStatus || badOut) {
    const hit = { at: new Date().toISOString(), id, name, ms: Date.now() - started, status, code, out, err: err.replace(/\0/g, '').slice(0, 300) };
    for (let k = 0; k < 5 && !hit.ran; k++) { try { hit.ran = wsl(`grep '^${id} ' ${ran} || echo NOT-RUN; sleep 0.1`).trim(); } catch (e) { hit.ranError = String(e.message).slice(0, 200); } }
    if (traced === 'on' && /^w/.test(hit.ran ?? '')) {
      const [, pid, ppid] = hit.ran.split(' ');
      try { hit.trace = wsl(`grep -E -- '-(${pid}|${ppid}) ' /sys/kernel/tracing/trace | tail -80; sleep 0.2`); } catch (e) { hit.trace = 'none: ' + String(e.message).slice(0, 200); }
    }
    hits.push(hit);
    console.log('HIT ' + JSON.stringify({ ...hit, trace: undefined }));
    if (hit.trace) console.log(`TRACE ${id}\n${hit.trace}`);
  }
}
fs.writeFileSync(`probe-out/${worker}.json`, JSON.stringify({ tally, hits }, null, 1));
console.log(`TALLY w${worker} ${JSON.stringify(tally)}`);
