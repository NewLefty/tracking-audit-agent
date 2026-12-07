#!/usr/bin/env node
// Usage:
//   node src/cli.js https://example.com [--json] [--no-click-ids] [--save-scan scan.json]
//   node src/cli.js --from-scan scan.json [--json]
// --save-scan keeps the raw page-load record so the checks can be re-run later
// with --from-scan, without visiting the site again.

import { readFile, writeFile } from 'node:fs/promises';
import { auditUrl, buildResult } from './audit.js';
import { scanPage } from './scan.js';
import { toMarkdown } from './report.js';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
};
const fromScan = flag('--from-scan');
const saveScan = flag('--save-scan');
const url = args.find((a, i) => !a.startsWith('--') && !['--from-scan', '--save-scan'].includes(args[i - 1]));

if (!url && !fromScan) {
  console.error('Usage: tracking-audit <url> [--json] [--no-click-ids] [--save-scan file] | --from-scan file [--json]');
  process.exit(2);
}

let result;
if (fromScan) {
  result = buildResult(JSON.parse(await readFile(fromScan, 'utf8')));
} else if (saveScan) {
  const t0 = Date.now();
  const scan = await scanPage(url, { addClickIds: !args.includes('--no-click-ids') });
  await writeFile(saveScan, JSON.stringify(scan, null, 2) + '\n');
  result = buildResult(scan, Date.now() - t0);
} else {
  result = await auditUrl(url, { addClickIds: !args.includes('--no-click-ids') });
}
process.stdout.write(args.includes('--json') ? JSON.stringify(result, null, 2) + '\n' : toMarkdown(result));
process.exit(result.counts.high > 0 ? 1 : 0);
