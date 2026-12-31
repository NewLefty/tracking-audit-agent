import { scanPage } from './scan.js';
import { classify } from './classify.js';
import { runChecks, positives, blockedPage } from './rules.js';

/**
 * Full audit of one URL: scan, classify, check.
 * Returns plain JSON so it can go straight to an MCP client or a file.
 */
export async function auditUrl(url, opts = {}) {
  const t0 = Date.now();
  const scan = await scanPage(url, opts);
  return buildResult(scan, Date.now() - t0);
}

export function buildResult(scan, durationMs = null) {
  const facts = classify(scan);
  const findings = runChecks(facts, scan);
  const blocked = blockedPage(scan);
  const counts = { high: 0, medium: 0, low: 0, info: 0 };
  for (const f of findings) counts[f.severity]++;
  return {
    url: scan.requestedUrl,
    finalUrl: scan.finalUrl,
    pageTitle: scan.title,
    scannedAt: scan.startedAt,
    durationMs,
    pageRole: scan.pageRole || 'landing',
    landedWithClickIds: scan.clickIds || null,
    requestCount: scan.requests.length,
    documentStatus: blocked ? blocked.status : scan.documentStatus ?? null,
    blocked,
    counts,
    findings,
    working: positives(facts, scan),
    detected: {
      gtmContainers: facts.gtmContainers,
      gtagLoaders: facts.gtagLoaders,
      ga4Events: facts.ga4.map((e) => ({ tid: e.tid, event: e.event, gcs: e.gcs, gcd: e.gcd, consent: e.consent, firstParty: e.firstParty, sandboxed: e.sandboxed })),
      platform: facts.platform,
      googleAds: facts.googleAds,
      metaPixel: facts.meta,
      consentDefault: facts.consentDefault,
      consentUpdate: facts.consentUpdate,
      consentModeSignals: (facts.consentSignals.find((c) => c.active) || facts.consentSignals[0]) ?? null,
      consentBanners: facts.cmps,
      otherTags: facts.otherTags,
      dataLayerEvents: facts.dataLayerEvents,
      crossDomainLinks: scan.outboundLinks || [],
      trackingCookies: scan.cookies
        .filter((c) => /^(_ga|_gcl|_fbp|_fbc|_gac|FPID|_uetsid|_ttp|li_)/.test(c.name))
        .map((c) => c.name),
    },
    limits: [
      'One page load only, as a first-time visitor who never answers the cookie banner.',
      'Sees browser tags only. Server-side events (Conversions API, Measurement Protocol, offline uploads) are invisible from outside.',
      'Conversions that fire after a form submit or purchase are not triggered. Audit the thank-you page itself (page role thank_you) to see those.',
      'The visit carries test click IDs, so it shows up in the site\'s analytics as an ad visit. Auditing a thank-you page can record a test conversion: only do that on sites you own or have permission to test.',
      'Consent defaults can depend on the visitor\'s region. This scan sees the defaults for wherever the scanning machine is.',
      'Sites with bot protection (Akamai, Cloudflare and similar) can refuse the headless browser. When the scan sees a block page it reports that instead of tracking findings; check those sites in a normal browser.',
    ],
  };
}
