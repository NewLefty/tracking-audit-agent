// compare_pages logic: cross-page tag gaps and thank-you pages without conversions.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { comparePages } from '../src/compare.js';
import { startFixtureServer } from './server.js';

let srv;
before(async () => {
  srv = await startFixtureServer();
});
after(() => srv.close());

test('compare flags a thank-you page with no conversions and a page missing the container', async () => {
  const out = await comparePages(
    [
      { url: `${srv.origin}/good.html`, role: 'landing' },
      { url: `${srv.origin}/no-tracking.html`, role: 'landing' },
      { url: `${srv.origin}/thank-you-no-conversion.html`, role: 'thank_you' },
    ],
    { routeHandler: srv.offline, waitMs: 500 },
  );
  assert.equal(out.rows.length, 3);
  assert.equal(out.rows[2].role, 'thank_you');
  const missing = out.findings.filter((f) => f.id === 'tag_missing_on_some_pages');
  assert.ok(missing.some((f) => f.title.includes('GTM-GOOD123') && f.evidence.includes('no-tracking.html')), JSON.stringify(missing));
  assert.ok(!missing.some((f) => f.evidence.includes('thank-you-no-conversion.html') && f.title.includes('GTM-GOOD123')));
  const ty = out.findings.find((f) => f.id === 'thank_you_no_conversion');
  assert.ok(ty, 'expected thank_you_no_conversion');
  assert.match(ty.evidence, /GA4: page_view/);
  assert.match(ty.evidence, /Google Ads: no conversion tag/);
  assert.match(ty.evidence, /Meta: PageView/);
});

test('compare passes a thank-you page that sends conversions everywhere', async () => {
  const out = await comparePages(
    [
      { url: `${srv.origin}/good.html`, role: 'landing' },
      { url: `${srv.origin}/thank-you-converts.html`, role: 'thank_you' },
    ],
    { routeHandler: srv.offline, waitMs: 500 },
  );
  assert.ok(!out.findings.some((f) => f.id === 'thank_you_no_conversion'), JSON.stringify(out.findings));
  assert.ok(!out.findings.some((f) => f.id === 'tag_missing_on_some_pages' && f.title.includes('GTM-GOOD123')));
});

test('compare leaves a blocked page out of the missing-tag comparison', async () => {
  const out = await comparePages(
    [
      { url: `${srv.origin}/good.html`, role: 'landing' },
      { url: `${srv.origin}/blocked-403-akamai.html`, role: 'landing' },
    ],
    { routeHandler: srv.offline, waitMs: 500 },
  );
  assert.equal(out.rows[1].blocked, true);
  assert.ok(out.rows[1].findings.includes('high:page_blocked'));
  assert.ok(!out.findings.some((f) => f.id === 'tag_missing_on_some_pages'), JSON.stringify(out.findings));
});
