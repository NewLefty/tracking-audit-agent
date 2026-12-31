// The audit checks. Each one reads the classified facts and returns either
// nothing (pass or not applicable) or a finding with evidence and a fix.
// Severity: high = data is wrong or missing today; medium = attribution or
// compliance gap; low = worth tidying; info = context for the reader.

import { TEST_CLICK_IDS } from './scan.js';
import { isSandboxUrl } from './classify.js';

const has = (arr) => Array.isArray(arr) && arr.length > 0;
const uniq = (arr) => [...new Set(arr)];

function adsAccounts(f) {
  return uniq([
    ...f.googleAds.map((a) => a.accountId),
    ...f.gtagLoaders.filter((g) => g.id.startsWith('AW-')).map((g) => g.id),
  ]);
}
function cookie(scan, name) {
  return scan.cookies.find((c) => c.name === name || c.name.startsWith(name));
}
/** Click IDs the scan landed with. Scans saved before this field existed used gclid + fbclid. */
function landedWith(scan) {
  return scan.clickIds || { gclid: TEST_CLICK_IDS.gclid, fbclid: TEST_CLICK_IDS.fbclid };
}
/**
 * Where Google Ads reads click IDs from: _gcl_* cookies (gclid in _gcl_aw, gbraid in _gcl_ag,
 * wbraid in _gcl_gb) or _gcl_ls local storage. A site script that logs the landing URL does not count.
 */
function googleClickIdStored(scan, value) {
  return (
    scan.cookies.some((c) => c.name.startsWith('_gcl_') && c.value.includes(value)) ||
    String((scan.localStorage || {})._gcl_ls || '').includes(value)
  );
}
/** The site's own capture: a cookie or storage key named for click IDs that holds the test value. */
function siteClickIdStores(scan, value) {
  const named = /gclid|gbraid|wbraid|fbclid|click_?id/i;
  const stores = [
    ...scan.cookies.map((c) => [c.name, c.value]),
    ...Object.entries({ ...scan.localStorage, ...scan.sessionStorage }),
  ];
  return stores
    .filter(([k, v]) => named.test(k) && !/^_gcl_|^_fbc/.test(k) && String(v).includes(value))
    .map(([k]) => k);
}

/**
 * Consent state as the page's own Google tags reported it. Hits arrive in a different
 * order on every load, so pick the same one each time: active consent mode first, then
 * the hit with the most signals set, then GA4 hits, then by value.
 */
const SIGNALS = ['ad_storage', 'analytics_storage', 'ad_user_data', 'ad_personalization'];
export function consentFromGcd(f) {
  const score = (c) => [c.active ? 1 : 0, SIGNALS.filter((k) => c[k].effective !== 'unset').length, /analytics/.test(c.host) ? 1 : 0];
  const sorted = [...f.consentSignals].sort((a, b) => {
    const sa = score(a);
    const sb = score(b);
    for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sb[i] - sa[i];
    return a.raw < b.raw ? -1 : a.raw > b.raw ? 1 : 0;
  });
  return sorted[0] || null;
}
function consentModeActive(f) {
  return (
    f.ga4.some((e) => e.gcs && !e.sandboxed) ||
    f.googleAds.some((a) => a.gcs) ||
    Boolean(f.consentDefault) ||
    f.consentSignals.some((c) => c.active)
  );
}
function adStorageDenied(f) {
  const c = consentFromGcd(f);
  if (c && c.active) return c.ad_storage.effective === 'denied';
  return f.ga4.some((e) => e.consent && e.consent.ad_storage === 'denied');
}

/**
 * The site's brand label: acme.com -> acme, acme.co.uk -> acme. Cross-domain linking only
 * helps on domains that run the same tags, so only domains containing it are judged.
 */
function brandOf(url) {
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  const labels = host.replace(/^www\./, '').split('.');
  if (labels.length < 2 || /^[\d.]+$/.test(host)) return null;
  const generic = ['co', 'com', 'org', 'net', 'gov', 'edu', 'ac'];
  const brand = labels.length >= 3 && generic.includes(labels[labels.length - 2]) ? labels[labels.length - 3] : labels[labels.length - 2];
  return brand.length >= 3 ? brand : null;
}
function ownedOutboundLinks(s) {
  const brand = brandOf(s.finalUrl || s.requestedUrl);
  return brand ? (s.outboundLinks || []).filter((l) => l.host.includes(brand)) : [];
}

/** Forms that collect contact details. A single-field signup (newsletter) is not a lead form. */
function leadForms(s) {
  return s.forms.filter((fm) => {
    const visible = fm.fields.filter((x) => !['hidden', 'submit', 'button', 'reset', 'image'].includes(x.type));
    const contact = fm.fields.some((x) => /email|phone|tel/i.test(x.name + x.type));
    const newsletter = fm.fields.some((x) => /newsletter|subscribe/i.test(x.name + ' ' + x.value)) || /newsletter|subscribe/i.test(fm.action);
    const login = fm.fields.some((x) => x.type === 'password');
    return contact && visible.length >= 2 && !newsletter && !login;
  });
}

// GA4 events that fire on any page by themselves, so they are not a sign of a conversion.
const ROUTINE_GA4 = new Set([
  'page_view', 'scroll', 'user_engagement', 'session_start', 'first_visit', 'click', 'file_download',
  'view_search_results', 'video_start', 'video_progress', 'video_complete', 'form_start',
]);
const ROUTINE_META = new Set(['PageView', 'ViewContent', 'Microdata', 'SubscribedButtonClick']);

/** Per platform present on the page: did it receive a conversion-type event? */
function conversionsByPlatform(f) {
  const out = [];
  if (has(f.ga4)) {
    const ev = uniq(f.ga4.map((e) => e.event));
    out.push({ platform: 'GA4', ok: ev.some((e) => !ROUTINE_GA4.has(e)), seen: ev.join(', ') });
  }
  if (has(adsAccounts(f))) {
    const conv = f.googleAds.filter((a) => a.kind === 'conversion');
    out.push({ platform: 'Google Ads', ok: conv.length > 0, seen: conv.length ? conv.map((a) => `${a.accountId}/${a.label}`).join(', ') : 'no conversion tag' });
  }
  if (has(f.meta.events)) {
    const ev = uniq(f.meta.events.map((e) => e.event));
    out.push({ platform: 'Meta', ok: ev.some((e) => !ROUTINE_META.has(e)), seen: ev.join(', ') });
  }
  return out;
}

// Meta's own pixel code can attach an event ID that starts with "ob3_plugin-set_".
// Community reports (Stape forum, 2022-2023) tie it to the pixel itself, not the site.
const AUTO_META_EID = /^ob3_plugin-set_/;

// Bot protection: some sites (Akamai, Cloudflare and others, common on dealer and
// enterprise sites) refuse automated browsers and serve a short block page instead.
// Then the scan sees no tags at all, which must not be reported as "no tracking".
const BLOCK_STATUS = new Set([401, 403, 429, 503]);
const BOT_WALL = [
  [/errors\.edgesuite\.net|akamai|reference #\d+\.[0-9a-f]+/i, 'Akamai'],
  [/attention required|just a moment\.\.\.|checking your browser|cf-chl|cloudflare ray id/i, 'Cloudflare'],
  [/incapsula|imperva|pardon our interruption/i, 'Imperva'],
  [/px-captcha|press (and|&) hold|perimeterx/i, 'HUMAN (PerimeterX)'],
  [/datadome/i, 'DataDome'],
  [/access denied|you have been blocked|request (unsuccessful|blocked)|403 forbidden/i, 'an access denied message'],
  // Not a bare "captcha": small normal pages often say "protected by reCAPTCHA".
  [/are you a robot|verify (that )?you are (a )?human|unusual traffic from your|complete the security check/i, 'a robot check'],
];
const withoutQuery = (u) => String(u || '').split(/[?#]/)[0];

/** HTTP status of the main page. Scans saved before documentStatus existed fall back to the request list. */
function documentStatusOf(s) {
  if (s.documentStatus) return s.documentStatus;
  const docs = (s.requests || []).filter((r) => r.resourceType === 'document' && withoutQuery(r.url) === withoutQuery(s.finalUrl));
  return docs.length ? docs[docs.length - 1].status : null;
}

/**
 * Signs that the site blocked the scan. A blocking status (401, 403, 429, 503) on the main
 * page is enough by itself. Block-page wording counts only on a small page, so a normal
 * page that happens to mention a captcha or the word forbidden is not flagged.
 * Returns null when the page looks like it loaded normally.
 */
export function blockedPage(s) {
  const status = documentStatusOf(s);
  const text = `${s.title || ''} ${s.bodyText || ''}`;
  const markers = uniq(BOT_WALL.filter(([re]) => re.test(text)).map(([, name]) => name));
  const small = (s.htmlLength ? s.htmlLength < 6000 : true) && (s.requests || []).length < 15;
  const statusBlocked = BLOCK_STATUS.has(status);
  if (!statusBlocked && !(markers.length && small)) return null;
  const reasons = [];
  if (statusBlocked) reasons.push(`the main page answered HTTP ${status}`);
  if (s.title) reasons.push(`page title "${String(s.title).slice(0, 80)}"`);
  if (markers.length) reasons.push(`block page signs: ${markers.join(', ')}`);
  reasons.push(`only ${(s.requests || []).length} network requests`);
  return { status, markers, requestCount: (s.requests || []).length, reasons };
}

export const CHECKS = [
  {
    id: 'page_blocked',
    severity: 'high',
    title: 'The site blocked the automated browser, so tracking results are not reliable',
    run: (f, s) => {
      const b = blockedPage(s);
      return b ? { evidence: `${b.reasons.join('; ')}.` } : null;
    },
    fix: 'This is not a tracking problem: the site\'s bot protection served a block page instead of the real one, so no tags could be checked. Check the page in a normal browser instead (Google Tag Assistant, or Chrome DevTools > Network), or ask the site owner to allow the scan.',
  },
  {
    id: 'page_load_failed',
    severity: 'high',
    title: 'The page did not finish loading',
    run: (f, s) => (s.loadError ? { evidence: s.loadError } : null),
    fix: 'Check the URL is public and loads without a login or bot block. Results below may be incomplete.',
  },
  {
    id: 'no_tracking_found',
    severity: 'high',
    title: 'No Google Tag Manager, GA4, Google Ads or Meta tracking found',
    run: (f) =>
      !has(f.gtmContainers) && !has(f.gtagLoaders) && !has(f.ga4) && !has(f.googleAds) && !f.meta.scriptLoaded
        ? { evidence: 'No requests to Google Tag Manager, Google Analytics, Google Ads or Meta during the page load.' }
        : null,
    fix: 'Install Google Tag Manager and set up GA4 plus the ad platforms you buy from, or check whether tags only load after a consent click.',
  },
  {
    id: 'multiple_gtm_containers',
    severity: 'medium',
    title: 'More than one Google Tag Manager container loads',
    run: (f) =>
      f.gtmContainers.length > 1 ? { evidence: f.gtmContainers.map((c) => c.id).join(', ') } : null,
    fix: 'Confirm every container is intended (agency leftovers are common). Two containers often fire the same tags twice.',
  },
  {
    id: 'hardcoded_tags_no_gtm',
    severity: 'low',
    title: 'Google tags are hardcoded on the page instead of managed in Google Tag Manager',
    // On Shopify the Google tags come from Shopify's own apps and customer events, where
    // moving everything into Google Tag Manager is not the recommended setup.
    run: (f) =>
      !has(f.gtmContainers) && has(f.gtagLoaders) && f.platform !== 'Shopify'
        ? { evidence: `gtag.js loads for ${f.gtagLoaders.map((g) => g.id).join(', ')}` }
        : null,
    fix: 'Move tags into Google Tag Manager so changes, triggers and consent are managed in one place without code deploys.',
  },
  {
    id: 'ga4_missing',
    severity: 'high',
    title: 'Google Tag Manager loads but no GA4 data is sent',
    run: (f) => (has(f.gtmContainers) && !has(f.ga4) ? { evidence: `Containers: ${f.gtmContainers.map((c) => c.id).join(', ')}; no /g/collect hits` } : null),
    fix: 'Add a Google tag with your GA4 measurement ID firing on all pages, or check it isn\'t blocked until consent with no consent mode.',
  },
  {
    id: 'ga4_duplicate_page_view',
    severity: 'high',
    title: 'GA4 page_view fires more than once on a single page load',
    run: (f) => {
      const byTid = {};
      for (const e of f.ga4) if (e.event === 'page_view') (byTid[e.tid] ||= []).push(e);
      const dupes = Object.entries(byTid).filter(([, hits]) => hits.length > 1);
      if (!dupes.length) return null;
      return {
        evidence: dupes
          .map(([t, hits]) => {
            const sandboxed = hits.filter((h) => h.sandboxed).length;
            const where = sandboxed ? ` (${sandboxed} from a Shopify custom pixel, ${hits.length - sandboxed} from the page itself)` : '';
            return `${t}: ${hits.length} page_view hits${where}`;
          })
          .join('; '),
      };
    },
    fix: 'Usually a Google tag in Google Tag Manager plus a hardcoded gtag.js, a page_view event tag on top of the Google tag, or on Shopify the Google & YouTube app plus a custom pixel in Customer Events. Keep one source. Pageviews and sessions are inflated until fixed.',
  },
  {
    id: 'ga4_sandbox_page_location',
    severity: 'medium',
    title: 'GA4 records Shopify\'s sandbox address instead of the real page',
    run: (f) => {
      const bad = f.ga4.filter((e) => isSandboxUrl(e.location));
      if (!bad.length) return null;
      const path = new URL(bad[0].location).pathname;
      const ads = f.googleAds.filter((a) => a.sandboxed).length;
      return {
        evidence:
          `${bad.length} GA4 hit(s) (${uniq(bad.map((e) => e.event)).join(', ')}) report page_location as ${path.slice(0, 90)}` +
          (ads ? `. The same custom pixel also sends at least ${ads} Google Ads hit(s), so the Google Ads tag runs twice too.` : ''),
      };
    },
    fix: 'A Shopify custom pixel sends GA4 from its sandbox iframe. Set page_location from the event context (event.context.document.location.href) in the pixel code, or remove the custom pixel if the Google & YouTube app already sends GA4. Until then, page reports show sandbox paths instead of real pages.',
  },
  {
    id: 'multiple_ga4_properties',
    severity: 'low',
    title: 'Data goes to more than one GA4 property',
    run: (f) => {
      const ids = uniq(f.ga4.map((e) => e.tid));
      return ids.length > 1 ? { evidence: ids.join(', ') } : null;
    },
    fix: 'Fine if intended (for example a roll-up property). Otherwise remove the extra one so reports don\'t disagree.',
  },
  {
    id: 'consent_mode_missing',
    severity: 'medium',
    title: 'Google consent mode is not set up',
    run: (f) => {
      const googleFires = has(f.ga4) || has(f.googleAds);
      if (!googleFires || consentModeActive(f) || has(f.cmps)) return null;
      const g = consentFromGcd(f);
      return {
        evidence: g
          ? `Google hits report gcd=${g.raw}: consent mode inactive, no default or update for any of the four signals. No consent default in the dataLayer.`
          : 'Google hits carry no consent signal and the dataLayer has no consent default command.',
      };
    },
    fix: 'Set consent defaults before any tag fires (consent mode v2: ad_storage, analytics_storage, ad_user_data, ad_personalization), and update them from your consent banner. Google\'s EU user consent policy requires consent from visitors in the EEA, UK and Switzerland, and consent mode is how Google tags receive that choice. For US-only traffic it is lower priority.',
  },
  {
    id: 'consent_mode_v2_incomplete',
    severity: 'medium',
    title: 'Consent mode is on but the v2 signals (ad_user_data, ad_personalization) are not set',
    run: (f) => {
      const g = consentFromGcd(f);
      if (g && g.active) {
        const missing = ['ad_user_data', 'ad_personalization'].filter((k) => g[k].effective === 'unset');
        return missing.length ? { evidence: `gcd=${g.raw}: ${missing.join(' and ')} have no default or update.` } : null;
      }
      if (!g && f.consentDefault) {
        const missing = ['ad_user_data', 'ad_personalization'].filter((k) => !(k in f.consentDefault));
        return missing.length ? { evidence: `Consent default sets ${Object.keys(f.consentDefault).join(', ')}; missing ${missing.join(' and ')}.` } : null;
      }
      return null;
    },
    fix: 'Add ad_user_data and ad_personalization to the consent default and to the update your banner sends. Without them, Google tags can\'t tell whether visitors in the EEA, UK and Switzerland agreed to ad personalization and sending user data, so those Google Ads features can\'t use that traffic.',
  },
  {
    id: 'consent_denied_by_default',
    severity: 'info',
    title: 'Ad and analytics cookies were off for this visit, so Google ran in cookieless mode',
    run: (f) => {
      const g = consentFromGcd(f);
      if (!g || !g.active) return null;
      const denied = ['ad_storage', 'analytics_storage'].filter((k) => g[k].default === 'denied' && g[k].update === 'unset');
      return denied.length ? { evidence: `gcd=${g.raw}: ${denied.join(' and ')} denied by default, and no banner choice was made during the scan.` } : null;
    },
    fix: 'Expected where the law requires opt-in. If these defaults also apply to visitors who don\'t need opt-in, set region-specific defaults, because GA4 and Google Ads then rely on modeled data and the gclid is not saved. Turning on url_passthrough helps carry click IDs across pages while cookies are off.',
  },
  {
    id: 'cmp_without_consent_mode',
    severity: 'medium',
    title: 'A cookie banner loads but Google tags don\'t receive its consent state',
    run: (f) =>
      has(f.cmps) && (has(f.ga4) || has(f.googleAds)) && !consentModeActive(f) ? { evidence: `Banner: ${f.cmps.join(', ')}` } : null,
    fix: 'Turn on the banner\'s Google consent mode integration (most CMPs have a Google Tag Manager template) so tags respect choices instead of just being blocked or ignored.',
  },
  {
    id: 'meta_pixel_missing_event_id',
    severity: 'medium',
    title: 'Meta pixel events have no event ID, so Conversions API events can\'t be deduplicated',
    run: (f) => {
      const missing = f.meta.events.filter((e) => !e.eventId);
      return missing.length ? { evidence: uniq(missing.map((e) => `${e.event} (pixel ${e.pixelId})`)).join(', ') } : null;
    },
    fix: 'Send an eventID with each browser event and the same event_id from the server (Conversions API). Without it Meta counts both, or you can\'t safely add server events at all.',
  },
  {
    id: 'meta_event_id_auto_generated',
    severity: 'info',
    title: 'Meta event IDs look generated by the pixel itself, not by the site',
    run: (f) => {
      const auto = f.meta.events.filter((e) => e.eventId && AUTO_META_EID.test(e.eventId));
      return auto.length ? { evidence: `${uniq(auto.map((e) => e.event)).join(', ')} carry eid=ob3_plugin-set_...` } : null;
    },
    fix: 'An ID like this only deduplicates if your server events send the same value. If you add the Conversions API, generate one event ID per event on the site and send it to both the pixel and the server.',
  },
  {
    id: 'meta_duplicate_pageview',
    severity: 'high',
    title: 'Meta PageView fires more than once for the same pixel',
    run: (f) => {
      const counts = {};
      for (const e of f.meta.events) if (e.event === 'PageView') counts[e.pixelId] = (counts[e.pixelId] || 0) + 1;
      const d = Object.entries(counts).filter(([, n]) => n > 1);
      return d.length ? { evidence: d.map(([p, n]) => `pixel ${p}: ${n} PageView events`).join('; ') } : null;
    },
    fix: 'The pixel is usually installed twice (theme or plugin plus Google Tag Manager). Remove one install.',
  },
  {
    id: 'meta_script_no_events',
    severity: 'medium',
    title: 'Meta pixel script loads but sends no events',
    run: (f) => (f.meta.scriptLoaded && !has(f.meta.events) ? { evidence: 'fbevents.js loaded, no facebook.com/tr requests' } : null),
    fix: 'Check fbq(\'init\') runs with a valid pixel ID and that PageView is tracked, or that consent isn\'t blocking it silently.',
  },
  {
    id: 'gclid_not_stored',
    severity: 'high',
    title: 'Google Ads click ID (gclid) is not saved when someone lands from an ad',
    run: (f, s) => {
      if (!has(adsAccounts(f)) || !landedWith(s).gclid) return null;
      if (adStorageDenied(f)) return null; // consent_denied_by_default explains this case
      if (googleClickIdStored(s, TEST_CLICK_IDS.gclid)) return null;
      const own = siteClickIdStores(s, TEST_CLICK_IDS.gclid);
      return {
        evidence:
          `Landed with gclid=${TEST_CLICK_IDS.gclid}; no _gcl_aw cookie or _gcl_ls storage afterward.` +
          (own.length ? ` The site keeps its own copy (${own.join(', ')}), which helps forms but is not read by Google Ads tags.` : ''),
      };
    },
    fix: 'Add a Conversion Linker tag (all pages) in Google Tag Manager, or turn on the Google tag\'s linker. Without it, conversions can\'t be tied back to the click.',
  },
  {
    id: 'gbraid_wbraid_not_stored',
    severity: 'high',
    title: 'iOS ad click ID (gbraid or wbraid) is not saved when someone lands from an ad',
    run: (f, s) => {
      const landed = landedWith(s);
      const param = landed.gbraid ? 'gbraid' : landed.wbraid ? 'wbraid' : null;
      if (!param || !has(adsAccounts(f)) || adStorageDenied(f)) return null;
      return googleClickIdStored(s, landed[param])
        ? null
        : { evidence: `Landed with ${param}=${landed[param]}; no _gcl_* cookie or _gcl_ls storage holds it afterward.` };
    },
    fix: 'Google sends gbraid or wbraid instead of gclid for many iOS clicks. The Conversion Linker in Google Tag Manager or the Google tag stores them automatically; a custom script that only reads gclid will drop these clicks. Use the Conversion Linker, or extend the script to read gbraid and wbraid.',
  },
  {
    id: 'no_google_ads_tag',
    severity: 'info',
    title: 'No Google Ads tag found',
    run: (f) => (!has(adsAccounts(f)) && (has(f.ga4) || has(f.gtmContainers)) ? { evidence: 'No AW- account seen on this page load.' } : null),
    fix: 'If the business runs Google Ads, add the Google Ads tag and Conversion Linker, or import GA4 key events into Google Ads.',
  },
  {
    id: 'cross_domain_links_not_decorated',
    severity: 'low',
    title: 'Links to the site\'s other domains don\'t carry the ad click ID',
    run: (f, s) => {
      const owned = ownedOutboundLinks(s);
      if (!has(adsAccounts(f)) || adStorageDenied(f) || !has(owned)) return null;
      const plain = owned.filter((l) => !l.decorated);
      if (!plain.length || plain.length < owned.length) return null;
      return { evidence: `No _gl linker parameter added when pressing links to: ${plain.map((l) => l.host).join(', ')}` };
    },
    fix: 'If these domains are part of your booking, checkout or sign-up flow, turn on "Enable linking across domains" in the Conversion Linker tag (and in the Google tag settings) and list them under Auto Link Domains. Otherwise the click ID stays behind and conversions on that domain go unattributed.',
  },
  {
    id: 'fbclid_not_stored',
    severity: 'medium',
    title: 'Meta click ID (fbclid) is not saved as the _fbc cookie',
    run: (f, s) => {
      if ((!f.meta.scriptLoaded && !has(f.meta.events)) || !landedWith(s).fbclid) return null;
      return cookie(s, '_fbc')
        ? null
        : { evidence: `Landed with fbclid=${TEST_CLICK_IDS.fbclid}; no _fbc cookie afterward.` };
    },
    fix: 'The pixel normally sets _fbc on landing. If it\'s missing, the pixel may load too late or first-party cookies may be off. Pass fbc to the Conversions API too.',
  },
  {
    id: 'forms_without_click_id_fields',
    severity: 'low',
    title: 'Forms on this page don\'t capture the ad click ID',
    run: (f, s) => {
      if (!has(adsAccounts(f)) && !f.meta.scriptLoaded) return null;
      const real = leadForms(s);
      if (!real.length) return null;
      const captures = real.some((fm) =>
        fm.fields.some((x) => /gclid|gbraid|wbraid|fbclid|click_?id/i.test(x.name) || x.value.includes(TEST_CLICK_IDS.gclid)),
      );
      return captures ? null : { evidence: `${real.length} lead form(s) with no hidden click ID field.` };
    },
    fix: 'Add hidden fields for gclid, gbraid, wbraid and fbclid filled from the URL or cookie, and map them into the CRM. That is what makes offline and closed-deal conversions possible later.',
  },
  {
    id: 'forms_missing_braid_fields',
    severity: 'low',
    title: 'Forms capture gclid but not gbraid or wbraid',
    run: (f, s) => {
      if (!has(adsAccounts(f))) return null;
      const real = leadForms(s);
      const names = (fm) => fm.fields.map((x) => x.name).join(' ');
      const gclidOnly = real.filter((fm) => /gclid/i.test(names(fm)) && !/gbraid|wbraid/i.test(names(fm)));
      return gclidOnly.length ? { evidence: `${gclidOnly.length} lead form(s) with a gclid field and no gbraid or wbraid field.` } : null;
    },
    fix: 'Many iOS ad clicks arrive with gbraid or wbraid instead of gclid. Add hidden fields for both and pass them to the CRM, or those leads can\'t be uploaded as offline conversions.',
  },
  {
    id: 'thank_you_no_conversion',
    severity: 'medium',
    title: 'The thank-you page doesn\'t send a conversion to every ad and analytics platform on it',
    run: (f, s) => {
      if (s.pageRole !== 'thank_you') return null;
      const rows = conversionsByPlatform(f);
      const missing = rows.filter((r) => !r.ok);
      if (!rows.length) return { evidence: 'No GA4, Google Ads or Meta tags fired on the thank-you page.' };
      return missing.length ? { evidence: missing.map((r) => `${r.platform}: ${r.seen}`).join('; ') } : null;
    },
    fix: 'Fire a key event (for example generate_lead) to GA4, a conversion tag to Google Ads and a Lead event to Meta on this page, each once per lead. A GA4 key event built from a page_view rule in the GA4 admin works for GA4 but is invisible here; Google Ads conversions imported from GA4 are also fine, so treat Google Ads as covered if you import.',
  },
  {
    id: 'ads_conversion_without_user_data',
    severity: 'low',
    title: 'Google Ads conversion fires without enhanced conversions data',
    run: (f) => {
      const conv = f.googleAds.filter((a) => a.kind === 'conversion');
      return conv.length && !conv.some((a) => a.hasUserData)
        ? { evidence: conv.map((a) => `${a.accountId}/${a.label}`).join(', ') }
        : null;
    },
    fix: 'Turn on enhanced conversions and pass hashed email or phone with the conversion. Note: this scan only sees conversions that fire on page load.',
  },
  {
    id: 'tracking_requests_failed',
    severity: 'medium',
    title: 'Some tracking requests failed',
    run: (f) =>
      has(f.failedTrackingRequests)
        ? { evidence: f.failedTrackingRequests.slice(0, 5).map((r) => `${r.status || r.error}: ${r.url}`).join('\n') }
        : null,
    fix: 'Check for blocked domains, a broken server-side tagging endpoint, or wrong IDs.',
  },
];

/** What is set up correctly, so the report isn't only bad news. */
export function positives(f, s) {
  const out = [];
  if (blockedPage(s)) return out;
  if (f.platform) out.push(`Platform: ${f.platform}.`);
  if (has(f.gtmContainers)) out.push(`Google Tag Manager installed (${f.gtmContainers.map((c) => c.id).join(', ')}).`);
  if (f.gtmContainers.some((c) => c.firstParty) || f.ga4.some((e) => e.firstParty))
    out.push('Server-side or first-party tagging detected (tags load from the site\'s own domain).');
  const ga = uniq(f.ga4.map((e) => e.tid));
  if (ga.length) out.push(`GA4 sending data (${ga.join(', ')}); events seen: ${uniq(f.ga4.map((e) => e.event)).join(', ')}.`);
  if (f.consentDefault) out.push(`Consent mode default set: ${JSON.stringify(f.consentDefault)}.`);
  const g = consentFromGcd(f);
  if (g && g.active) {
    const v2 = ['ad_storage', 'analytics_storage', 'ad_user_data', 'ad_personalization'].every((k) => g[k].effective !== 'unset');
    out.push(`Consent mode active as Google tags report it (gcd=${g.raw})${v2 ? ', with all four v2 signals set' : ''}.`);
  }
  const ads = adsAccounts(f);
  if (ads.length) out.push(`Google Ads tag present (${ads.join(', ')}).`);
  const landed = landedWith(s);
  for (const p of ['gclid', 'gbraid', 'wbraid']) {
    if (!landed[p]) continue;
    if (ads.length && googleClickIdStored(s, landed[p])) out.push(`${p} saved on landing where Google Ads reads it (_gcl_* cookie or _gcl_ls).`);
    const own = siteClickIdStores(s, landed[p]);
    if (own.length) out.push(`The site saves ${p} in its own storage (${own.join(', ')}), ready for form or CRM capture.`);
  }
  const linked = ownedOutboundLinks(s).filter((l) => l.decorated);
  if (linked.length) out.push(`Cross-domain linking adds _gl to links to: ${linked.map((l) => l.host).join(', ')}.`);
  const pixels = uniq(f.meta.events.map((e) => e.pixelId));
  if (pixels.length) out.push(`Meta pixel sending events (${pixels.join(', ')}).`);
  if (f.meta.events.length && f.meta.events.every((e) => e.eventId && !AUTO_META_EID.test(e.eventId)))
    out.push('Meta events carry event IDs set by the site or its platform (needed for Conversions API dedup).');
  if (cookie(s, '_fbc')) out.push('fbclid saved as _fbc.');
  if (f.cmps.length) out.push(`Consent banner detected: ${f.cmps.join(', ')}.`);
  if (s.pageRole === 'thank_you') {
    const ok = conversionsByPlatform(f).filter((r) => r.ok);
    if (ok.length) out.push(`Thank-you page sends conversions to: ${ok.map((r) => `${r.platform} (${r.seen})`).join('; ')}.`);
  }
  return out;
}

const ORDER = { high: 0, medium: 1, low: 2, info: 3 };

export function runChecks(facts, scan) {
  const findings = [];
  // A blocked page shows the block page, not the site, so every other check would be
  // judging the wrong page. Report the block (and a load failure, if any) and stop.
  const blocked = Boolean(blockedPage(scan));
  for (const c of CHECKS) {
    if (blocked && !['page_blocked', 'page_load_failed'].includes(c.id)) continue;
    const r = c.run(facts, scan);
    if (r) findings.push({ id: c.id, severity: c.severity, title: c.title, evidence: r.evidence, fix: c.fix });
  }
  return findings.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
}
