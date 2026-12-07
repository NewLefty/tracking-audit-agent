// Turns the raw request log into tracking facts: which containers, IDs and
// events fired, with which consent and user-data signals.

const GOOGLE_ANY = /(^|\.)(google-analytics\.com|analytics\.google\.com|googletagmanager\.com|doubleclick\.net|googleadservices\.com|googlesyndication\.com|google\.[a-z.]+)$/;
const GOOGLE_HOSTS = /(^|\.)(googletagmanager\.com|google-analytics\.com|analytics\.google\.com)$/;

const OTHER_TAGS = [
  ['TikTok pixel', /analytics\.tiktok\.com/],
  ['LinkedIn Insight', /(snap\.licdn\.com|px\.ads\.linkedin\.com)/],
  ['Microsoft Ads (UET)', /bat\.bing\.com/],
  ['Microsoft Clarity', /clarity\.ms/],
  ['Hotjar', /hotjar\.com/],
  ['Pinterest tag', /(ct\.pinterest\.com|s\.pinimg\.com\/ct)/],
  ['Snap pixel', /tr\.snapchat\.com|sc-static\.net/],
  ['Reddit pixel', /(alb\.reddit\.com|redditstatic\.com\/ads)/],
  ['X (Twitter) pixel', /(static\.ads-twitter\.com|analytics\.twitter\.com|t\.co\/i\/adsct)/],
  ['HubSpot tracking', /(js\.hs-scripts\.com|js\.hs-analytics\.net|track\.hubspot\.com)/],
  ['Segment', /cdn\.segment\.com|api\.segment\.io/],
  ['CallRail', /cdn\.callrail\.com/],
  ['Klaviyo', /static\.klaviyo\.com|a\.klaviyo\.com/],
  ['CallTrackingMetrics', /(^|\.)tctm\.co\//],
  ['Google Merchant Center tag', /merchant-center-analytics\.goog/],
];

const CMPS = [
  ['OneTrust', /cdn\.cookielaw\.org|onetrust\.com/],
  ['Cookiebot', /consent\.cookiebot\.(com|eu)/],
  ['Usercentrics', /usercentrics\.eu/],
  ['CookieYes', /cdn-cookieyes\.com/],
  ['Termly', /app\.termly\.io/],
  ['Osano', /cmp\.osano\.com/],
  ['iubenda', /cdn\.iubenda\.com/],
  ['Didomi', /sdk\.privacy-center\.org/],
  ['TrustArc', /consent\.trustarc\.com/],
  ['Complianz', /complianz/],
];

function parseQs(s) {
  const out = {};
  if (!s) return out;
  for (const [k, v] of new URLSearchParams(s)) out[k] = v;
  return out;
}

/** Extracts simple key/value pairs from a multipart body (Meta sometimes posts these). */
function parseMultipart(body) {
  const out = {};
  const re = /name="([^"]+)"\r?\n\r?\n([^\r\n]*)/g;
  let m;
  while ((m = re.exec(body))) out[m[1]] = m[2];
  return out;
}

/**
 * gcd is sent on every Google tag hit and carries consent mode v2 state for
 * ad_storage, analytics_storage, ad_user_data and ad_personalization.
 * Layout follows Stape's open-source decoder (github.com/stape-io/consent-parser-variable,
 * commit 0a01887, 2026-11-30): "1" + one 2-char block per signal + flags char + 2 chars.
 * In each block the 2nd char is base64url; bits 2-3 = default, bits 0-1 = update
 * (3 granted, 2 denied, 1 not set). Flags bit 2 = consent mode active.
 */
const B64URL = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_';
const GCD_SIGNALS = ['ad_storage', 'analytics_storage', 'ad_user_data', 'ad_personalization'];
const GCD_STATE = [null, 'unset', 'denied', 'granted'];

export function decodeGcd(gcd) {
  if (typeof gcd !== 'string' || gcd.length !== 12 || gcd[0] !== '1') return null;
  const n = (i) => B64URL.indexOf(gcd[i]);
  for (let i = 1; i < 12; i++) if (n(i) === -1) return null;
  const out = { raw: gcd, active: Boolean((n(9) >> 2) & 1) };
  GCD_SIGNALS.forEach((sig, i) => {
    const v = n(2 + i * 2);
    const def = GCD_STATE[(v >> 2) & 3];
    const upd = GCD_STATE[v & 3];
    out[sig] = { default: def, update: upd, effective: upd !== 'unset' ? upd : def };
  });
  return out;
}

/** True when the hit came from a Shopify custom pixel sandbox iframe, not the page itself. */
export function isSandboxUrl(url) {
  return /\/(web-pixels|wpm)@[^/]*\/.*\/sandbox\//.test(url || '');
}

/** gcs=G1xy → ad_storage x, analytics_storage y (1 granted, 0 denied). */
export function decodeGcs(gcs) {
  if (!gcs || !/^G1[01-][01-]$/.test(gcs)) return null;
  const v = (c) => (c === '1' ? 'granted' : c === '0' ? 'denied' : 'unset');
  return { ad_storage: v(gcs[2]), analytics_storage: v(gcs[3]) };
}

export function classify(scan) {
  const out = {
    gtmContainers: [], // { id, host, firstParty }
    gtagLoaders: [], // { id, host }
    ga4: [], // { tid, event, host, firstParty, gcs, consent, params }
    googleAds: [], // { accountId, kind, label, hasUserData, host }
    consentSignals: [], // decoded gcd per Google hit sent from the page itself
    platform: null,
    meta: { scriptLoaded: false, events: [] }, // events: { pixelId, event, eventId }
    otherTags: [],
    cmps: [],
    failedTrackingRequests: [],
  };
  const otherSet = new Set();
  const cmpSet = new Set();

  for (const r of scan.requests) {
    let u;
    try {
      u = new URL(r.url);
    } catch {
      continue;
    }
    const host = u.hostname;
    const path = u.pathname;
    const qs = parseQs(u.search);
    let isTracking = false;

    // Google Tag Manager container (Google-hosted or first-party server-side)
    if (/\/gtm\.js$/.test(path) && /^GTM-/.test(qs.id || '')) {
      isTracking = true;
      if (!out.gtmContainers.some((c) => c.id === qs.id)) {
        out.gtmContainers.push({ id: qs.id, host, firstParty: !GOOGLE_HOSTS.test(host) });
      }
    }

    // gtag.js loader (hardcoded Google tag)
    if (/\/gtag\/js$/.test(path) && qs.id) {
      isTracking = true;
      if (!out.gtagLoaders.some((g) => g.id === qs.id)) out.gtagLoaders.push({ id: qs.id, host });
    }

    // GA4 hits: /g/collect, one URL can carry several events in the POST body
    // Hits from a Shopify custom pixel run inside a sandbox iframe; tell them apart by frame.
    const fromSandbox = isSandboxUrl(r.frameUrl);

    if (/\/g\/collect$/.test(path) && /^G-/.test(qs.tid || '')) {
      isTracking = true;
      const lines = r.postData ? r.postData.split('\n').filter(Boolean) : [''];
      for (const line of lines) {
        const p = { ...qs, ...parseQs(line) };
        if (!p.en) continue;
        out.ga4.push({
          tid: p.tid,
          event: p.en,
          host,
          firstParty: !GOOGLE_HOSTS.test(host),
          gcs: p.gcs || null,
          gcd: p.gcd || null,
          consent: decodeGcs(p.gcs),
          location: p.dl || null,
          sandboxed: fromSandbox || isSandboxUrl(p.dl),
          params: p,
        });
      }
    }

    // Google Ads: conversions, remarketing, conversion linker pings
    const adsMatch =
      path.match(/\/pagead\/(viewthroughconversion|conversion|1p-conversion|1p-user-list)\/(\d+)/) || null;
    // With ad_storage denied, the Google Ads tag still sends a cookieless page ping to /ccm/collect.
    if (/\/ccm\/collect$/.test(path) && /^AW-\d+$/.test(qs.tid || '') && /(google\.[a-z.]+|googlesyndication\.com|doubleclick\.net)$/.test(host)) {
      isTracking = true;
      out.googleAds.push({ accountId: qs.tid, kind: 'ping', label: null, hasUserData: false, gcs: qs.gcs || null, host, sandboxed: fromSandbox || isSandboxUrl(qs.dl) });
    }
    if (adsMatch && /(googleadservices\.com|doubleclick\.net|google\.[a-z.]+)$/.test(host)) {
      isTracking = true;
      const kindMap = {
        viewthroughconversion: 'remarketing',
        '1p-user-list': 'remarketing',
        conversion: 'conversion',
        '1p-conversion': 'conversion',
      };
      out.googleAds.push({
        accountId: `AW-${adsMatch[2]}`,
        kind: qs.label ? 'conversion' : kindMap[adsMatch[1]],
        label: qs.label || null,
        hasUserData: Boolean(qs.em || qs.ec_mode),
        gcs: qs.gcs || null,
        host,
        sandboxed: fromSandbox || isSandboxUrl(qs.url),
      });
    }

    // Meta pixel
    if (/connect\.facebook\.net$/.test(host) && /fbevents\.js|signals\/config/.test(path)) {
      isTracking = true;
      out.meta.scriptLoaded = true;
    }
    if (/(^|\.)facebook\.com$/.test(host) && /^\/tr\/?$/.test(path)) {
      isTracking = true;
      let p = { ...qs };
      if (r.postData) {
        p = { ...p, ...(r.postData.includes('name="') ? parseMultipart(r.postData) : parseQs(r.postData)) };
      }
      if (p.id && p.ev) {
        out.meta.events.push({ pixelId: p.id, event: p.ev, eventId: p.eid || null });
      }
    }

    // Consent state as Google tags saw it, from the page's own hits (sandboxed pixels have none).
    const gcdRaw = qs.gcd || (r.postData && parseQs(r.postData.split('\n')[0]).gcd);
    if (gcdRaw && GOOGLE_ANY.test(host) && !fromSandbox && !isSandboxUrl(qs.dl) && !isSandboxUrl(qs.url)) {
      const d = decodeGcd(gcdRaw);
      if (d) out.consentSignals.push({ ...d, host });
    }

    if (!out.platform && (/(^|\.)cdn\.shopify\.com$/.test(host) || /^\/\.well-known\/shopify\//.test(path) || isSandboxUrl(r.url))) {
      out.platform = 'Shopify';
    }

    for (const [name, re] of OTHER_TAGS) {
      if (re.test(host + path) && !otherSet.has(name)) {
        otherSet.add(name);
        out.otherTags.push(name);
        isTracking = true;
      }
    }
    for (const [name, re] of CMPS) {
      if (re.test(host + path) && !cmpSet.has(name)) {
        cmpSet.add(name);
        out.cmps.push(name);
      }
    }

    if (isTracking && (r.failed || (r.status && r.status >= 400))) {
      out.failedTrackingRequests.push({ url: r.url.slice(0, 200), status: r.status, error: r.failed });
    }
  }

  out.consentDefault = findConsentCommand(scan.dataLayer, 'default');
  out.consentUpdate = findConsentCommand(scan.dataLayer, 'update');
  out.dataLayerEvents = (scan.dataLayer || [])
    .filter((e) => e && typeof e === 'object' && !Array.isArray(e) && typeof e.event === 'string')
    .map((e) => e.event);
  return out;
}

function findConsentCommand(dataLayer, kind) {
  if (!Array.isArray(dataLayer)) return null;
  for (const e of dataLayer) {
    if (Array.isArray(e) && e[0] === 'consent' && e[1] === kind) return e[2] || {};
  }
  return null;
}
