#!/usr/bin/env node
//
// Writes docs/reference/symbols.md from client/src/symbolGuide/symbolGuide.ts:
//
//   npm run generate:symbol-guide
//
// A unit test fails while the checked-in page differs from what this writes.
// Runs only under `tsx`: plain `node` cannot resolve the `.ts` import below. It must
// stay .mjs, for the reason given in generate-gci-optional-functions.mjs.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderSymbolGuideMarkdown } from '../client/src/symbolGuide/symbolGuideMarkdown.ts';

const OUTPUT_PATH = fileURLToPath(new URL('../docs/reference/symbols.md', import.meta.url));
writeFileSync(OUTPUT_PATH, renderSymbolGuideMarkdown());
console.log(`Wrote ${OUTPUT_PATH}`);
