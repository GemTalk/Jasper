// CPU load plus many new small files on C:.
import fs from 'fs'; import os from 'os'; import path from 'path';
for (;;) { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'load-')); for (let i = 0; i < 300; i++) fs.writeFileSync(path.join(d, `${i}`), Buffer.alloc(40_000, i)); fs.rmSync(d, { recursive: true, force: true }); }
