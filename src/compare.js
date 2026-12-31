// Audits several pages of one site and compares them: catches pages where a
// container or GA4 property is missing, and thank-you pages that send no conversion.

import { auditUrl } from './audit.js';

const uniq = (arr) => [...new Set(arr)];

/**
 * @param {{url: string, role?: 'landing'|'thank_you'}[]} pages
 * @param {object} [opts] passed to auditUrl for every page
 */
export async function comparePages(pages, opts = {}) {
  const results = [];
  for (const p of pages) {
    try {
      results.push({ page: p, result: await auditUrl(p.url, { ...opts, pageRole: p.role || 'landing' }) });
    } catch (err) {
      results.push({ page: p, error: err.message });
    }
  }
  return summarize(results);
}

export function summarize(results) {
  const ok = results.filter((r) => r.result);
  const rows = results.map(({ page, result, error }) =>
    error
      ? { url: page.url, role: page.role || 'landing', error }
      : {
          url: page.url,
          role: result.pageRole,
          blocked: Boolean(result.blocked),
          gtm: result.detected.gtmContainers.map((c) => c.id),
          ga4: uniq(result.detected.ga4Events.map((e) => e.tid)),
          googleAds: uniq(result.detected.googleAds.map((a) => a.accountId)),
          metaPixels: uniq(result.detected.metaPixel.events.map((e) => e.pixelId)),
          ga4Events: uniq(result.detected.ga4Events.map((e) => e.event)),
          findings: result.findings.map((f) => `${f.severity}:${f.id}`),
        },
  );

  const findings = [];
  for (const [key, label] of [
    ['gtm', 'Google Tag Manager container'],
    ['ga4', 'GA4 property'],
    ['googleAds', 'Google Ads account'],
    ['metaPixels', 'Meta pixel'],
  ]) {
    // A blocked page shows no tags because the scan never saw the real page, so leave it out.
    const okRows = rows.filter((r) => !r.error && !r.blocked);
    const all = uniq(okRows.flatMap((r) => r[key]));
    for (const id of all) {
      const missing = okRows.filter((r) => !r[key].includes(id));
      if (missing.length) {
        findings.push({
          id: 'tag_missing_on_some_pages',
          severity: 'high',
          title: `${label} ${id} is missing on some pages`,
          evidence: `Missing on: ${missing.map((r) => r.url).join(', ')}`,
          fix: 'Make sure the same container and tags load on every page, including thank-you and checkout pages built on other templates or tools.',
        });
      }
    }
  }
  for (const { page, result } of ok) {
    const f = result.findings.find((x) => x.id === 'thank_you_no_conversion');
    if (f) findings.push({ ...f, evidence: `${page.url}: ${f.evidence}` });
  }
  return { rows, findings };
}
