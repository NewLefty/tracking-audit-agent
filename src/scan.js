// Loads one page in a headless browser and records everything the audit needs:
// every network request, cookies, storage, the dataLayer, and forms.
// It never clicks a consent banner, so the result shows what fires by default.

import { chromium } from 'playwright';

export const TEST_CLICK_IDS = {
  gclid: 'AUDIT_TEST_GCLID_123',
  gbraid: 'AUDIT_TEST_GBRAID_789',
  wbraid: 'AUDIT_TEST_WBRAID_012',
  fbclid: 'AUDIT_TEST_FBCLID_456',
};

// Sites that are almost never part of a business's own sign-up or checkout flow,
// so a missing linker parameter on links to them is not a problem.
const NOT_OWNED = /(^|\.)(facebook|instagram|twitter|x|linkedin|youtube|youtu|tiktok|pinterest|google|goo|apple|microsoft|bing|yelp|wikipedia|reddit|threads|wa|whatsapp|t|bsky|github|gstatic|shopify|wordpress|wix|squarespace|amazon|bbb)\.[a-z.]+$/;

/**
 * @param {string} url
 * @param {object} [opts]
 * @param {number} [opts.waitMs] extra wait after load, for tags that fire late
 * @param {boolean} [opts.addClickIds] append test click IDs to the URL
 * @param {'gclid'|'gbraid'|'wbraid'} [opts.googleClickId] which Google click ID to land with (default gclid)
 * @param {'landing'|'thank_you'} [opts.pageRole] what kind of page this is, for page-specific checks
 * @param {(route: import('playwright').Route) => Promise<void>} [opts.routeHandler]
 *   optional request interceptor (tests use it to stay offline)
 */
export async function scanPage(url, opts = {}) {
  const { waitMs = 4000, addClickIds = true, googleClickId = 'gclid', pageRole = 'landing', routeHandler, timeoutMs = 30000 } = opts;
  if (!['gclid', 'gbraid', 'wbraid'].includes(googleClickId)) throw new Error(`Unknown Google click ID: ${googleClickId}`);

  const target = new URL(url);
  const clickIds = {};
  if (addClickIds) {
    clickIds[googleClickId] = TEST_CLICK_IDS[googleClickId];
    clickIds.fbclid = TEST_CLICK_IDS.fbclid;
    for (const [k, v] of Object.entries(clickIds)) target.searchParams.set(k, v);
  }

  const browser = await chromium.launch();
  const context = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 TrackingAuditAgent/0.2',
    viewport: { width: 1366, height: 900 },
  });
  if (routeHandler) await context.route('**/*', routeHandler);

  const page = await context.newPage();
  const requests = [];
  const byRequest = new Map();

  page.on('request', (req) => {
    const entry = {
      url: req.url(),
      method: req.method(),
      postData: safePostData(req),
      resourceType: req.resourceType(),
      frameUrl: frameUrlOf(req),
      status: null,
      failed: null,
    };
    byRequest.set(req, entry);
    requests.push(entry);
  });
  page.on('response', (res) => {
    const entry = byRequest.get(res.request());
    if (entry) entry.status = res.status();
  });
  page.on('requestfailed', (req) => {
    const entry = byRequest.get(req);
    if (entry) entry.failed = req.failure()?.errorText ?? 'failed';
  });

  const startedAt = new Date().toISOString();
  let loadError = null;
  let documentStatus = null;
  try {
    const res = await page.goto(target.toString(), { waitUntil: 'load', timeout: timeoutMs });
    documentStatus = res ? res.status() : null;
    // Some tags wait for scroll or idle time; nudge the page, then wait.
    await page.mouse.wheel(0, 800).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(waitMs);
  } catch (err) {
    loadError = String(err.message || err).split('\n')[0];
  }

  // Cross-domain links: Google's linker adds _gl to a link when it is pressed,
  // so press (mousedown only, never click) the first link to each other domain
  // and read the address back. Nothing navigates. The checks decide which of
  // these domains belong to the site.
  const outboundLinks = loadError
    ? []
    : await page
        .evaluate(async (notOwnedSrc) => {
          const notOwned = new RegExp(notOwnedSrc);
          const base = (h) => h.replace(/^www\./, '').split('.').slice(-2).join('.');
          const here = base(location.hostname);
          const seen = new Map();
          for (const a of document.querySelectorAll('a[href]')) {
            let u;
            try {
              u = new URL(a.href, location.href);
            } catch {
              continue;
            }
            if (!/^https?:$/.test(u.protocol) || base(u.hostname) === here || notOwned.test(u.hostname)) continue;
            if (!seen.has(u.hostname) && seen.size < 10) seen.set(u.hostname, a);
          }
          const out = [];
          for (const [host, a] of seen) {
            const opts = { bubbles: true, cancelable: true, view: window, button: 0 };
            a.dispatchEvent(new MouseEvent('mousedown', opts));
            await new Promise((r) => setTimeout(r, 150));
            out.push({ host, decorated: /[?&#]_gl=/.test(a.href), href: a.href.slice(0, 200) });
          }
          return out;
        }, NOT_OWNED.source)
        .catch(() => []);

  const pageState = await page
    .evaluate(() => {
      const toPlain = (v, depth = 0) => {
        if (depth > 4) return '[depth]';
        if (v === null || typeof v !== 'object') return typeof v === 'function' ? '[function]' : v;
        if (Object.prototype.toString.call(v) === '[object Arguments]' || Array.isArray(v)) {
          return Array.from(v).map((x) => toPlain(x, depth + 1));
        }
        if (v instanceof Element) return `[element ${v.tagName}]`;
        const out = {};
        for (const k of Object.keys(v).slice(0, 50)) out[k] = toPlain(v[k], depth + 1);
        return out;
      };
      const dump = (store) => {
        const out = {};
        try {
          for (let i = 0; i < store.length; i++) {
            const k = store.key(i);
            out[k] = String(store.getItem(k)).slice(0, 500);
          }
        } catch (e) {}
        return out;
      };
      const forms = Array.from(document.forms).map((f) => ({
        action: f.getAttribute('action') || '',
        fields: Array.from(f.elements)
          .filter((el) => el.name || el.id)
          .map((el) => ({
            name: el.name || el.id,
            type: (el.getAttribute('type') || el.tagName).toLowerCase(),
            value: el.type === 'hidden' ? String(el.value).slice(0, 200) : '',
          })),
      }));
      return {
        title: document.title,
        // A short sample of the visible text and the page size, so the checks can tell
        // a bot-protection block page from a real page.
        bodyText: (document.body ? document.body.innerText : '').replace(/\s+/g, ' ').trim().slice(0, 1500),
        htmlLength: document.documentElement ? document.documentElement.outerHTML.length : 0,
        dataLayer: Array.isArray(window.dataLayer) ? toPlain(window.dataLayer.slice(0, 100)) : null,
        localStorage: dump(window.localStorage),
        sessionStorage: dump(window.sessionStorage),
        forms,
        iframeCount: document.querySelectorAll('iframe').length,
      };
    })
    .catch(() => ({ title: '', bodyText: '', htmlLength: 0, dataLayer: null, localStorage: {}, sessionStorage: {}, forms: [], iframeCount: 0 }));

  const cookies = (await context.cookies()).map((c) => ({
    name: c.name,
    value: c.value.slice(0, 300),
    domain: c.domain,
  }));
  const finalUrl = page.url();
  await browser.close();

  return {
    requestedUrl: url,
    scannedUrl: target.toString(),
    clickIds,
    pageRole,
    outboundLinks,
    finalUrl,
    startedAt,
    loadError,
    documentStatus,
    requests,
    cookies,
    ...pageState,
  };
}

function frameUrlOf(req) {
  try {
    return req.frame().url().slice(0, 300);
  } catch {
    return null; // service worker requests have no frame
  }
}

function safePostData(req) {
  try {
    const d = req.postData();
    return d ? d.slice(0, 20000) : null;
  } catch {
    return null; // binary body
  }
}
