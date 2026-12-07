// Runs the real browser scan against local test pages with known problems.
// All external requests are intercepted, so the tests run offline and never
// send anything to Google or Meta.
//
// expected.json keys are fixture file names; "file.html#variant" runs the same
// file again with different options. Each entry can set:
//   opts                         options passed to the audit (googleClickId, pageRole)
//   fakeOrigin                   load the page as https://www.acme-shop.test/ instead of 127.0.0.1
//   mustInclude / mustExclude    finding ids
//   maxHighOrMedium              cap on high plus medium findings
//   evidenceIncludes             { findingId: "text the evidence must contain" }
//   evidenceExcludes             { findingId: "text the evidence must not contain" }
//   workingIncludes / workingExcludes   text that must (not) appear in "what is working"
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { auditUrl } from '../src/audit.js';
import { decodeGcs, decodeGcd, isSandboxUrl } from '../src/classify.js';
import { toMarkdown } from '../src/report.js';
import { startFixtureServer, FAKE_ORIGIN } from './server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const expected = JSON.parse(await readFile(path.join(here, 'expected.json'), 'utf8'));

let srv;
before(async () => {
  srv = await startFixtureServer();
});
after(() => srv.close());

for (const [key, exp] of Object.entries(expected)) {
  if (key.startsWith('_')) continue;
  const file = key.split('#')[0];
  test(`fixture ${key}`, async () => {
    const origin = exp.fakeOrigin ? FAKE_ORIGIN : srv.origin;
    const r = await auditUrl(`${origin}/${file}`, { routeHandler: srv.offline, waitMs: 500, ...(exp.opts || {}) });
    const ids = r.findings.map((f) => f.id);
    const byId = Object.fromEntries(r.findings.map((f) => [f.id, f]));
    for (const id of exp.mustInclude || []) assert.ok(ids.includes(id), `${key}: expected ${id}, got [${ids.join(', ')}]`);
    for (const id of exp.mustExclude || []) assert.ok(!ids.includes(id), `${key}: did not expect ${id}`);
    if (exp.maxHighOrMedium !== undefined) {
      assert.ok(r.counts.high + r.counts.medium <= exp.maxHighOrMedium, `${key}: high/medium findings: [${ids.join(', ')}]`);
    }
    for (const [id, text] of Object.entries(exp.evidenceIncludes || {})) {
      assert.ok(String(byId[id]?.evidence).includes(text), `${key}: ${id} evidence should include "${text}", got "${byId[id]?.evidence}"`);
    }
    for (const [id, text] of Object.entries(exp.evidenceExcludes || {})) {
      assert.ok(!String(byId[id]?.evidence).includes(text), `${key}: ${id} evidence should not include "${text}"`);
    }
    const working = r.working.join('\n');
    for (const text of exp.workingIncludes || []) assert.ok(working.includes(text), `${key}: working should include "${text}", got:\n${working}`);
    for (const text of exp.workingExcludes || []) assert.ok(!working.includes(text), `${key}: working should not include "${text}"`);
    assert.match(toMarkdown(r), /## Findings/);
  });
}

test('decodeGcs reads consent mode signals', () => {
  assert.deepEqual(decodeGcs('G111'), { ad_storage: 'granted', analytics_storage: 'granted' });
  assert.deepEqual(decodeGcs('G100'), { ad_storage: 'denied', analytics_storage: 'denied' });
  assert.deepEqual(decodeGcs('G101'), { ad_storage: 'denied', analytics_storage: 'granted' });
  assert.equal(decodeGcs('bogus'), null);
});

test('decodeGcd reads consent mode v2 defaults and updates', () => {
  // Values seen on the three real sites audited in December 2026, plus a banner accept.
  const off = decodeGcd('13l3l3l3l1l1');
  assert.equal(off.active, false);
  assert.equal(off.ad_user_data.effective, 'unset');
  const denied = decodeGcd('13p3p3p3p5l1');
  assert.equal(denied.active, true);
  assert.deepEqual(denied.ad_storage, { default: 'denied', update: 'unset', effective: 'denied' });
  const granted = decodeGcd('13t3t3t3t5l1');
  assert.equal(granted.ad_personalization.effective, 'granted');
  const accepted = decodeGcd('13r3r3r3r5l1');
  assert.deepEqual(accepted.analytics_storage, { default: 'denied', update: 'granted', effective: 'granted' });
  const v1only = decodeGcd('13t3t3l3l5l1');
  assert.equal(v1only.ad_storage.effective, 'granted');
  assert.equal(v1only.ad_user_data.effective, 'unset');
  assert.equal(decodeGcd('13l3'), null);
  assert.equal(decodeGcd('23l3l3l3l1l1'), null);
});

test('isSandboxUrl spots Shopify custom pixel iframes', () => {
  assert.ok(isSandboxUrl('https://shop.example/web-pixels@d4a5/custom/web-pixel-850@10/sandbox/modern/?gclid=x'));
  assert.ok(!isSandboxUrl('https://shop.example/collections/sandbox'));
});
