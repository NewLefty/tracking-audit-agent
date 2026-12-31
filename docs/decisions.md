# Decision log

Newest first. Each entry: what was decided, the options considered, and why.

## 2026-12-04: Judge cross-domain links only on domains that contain the site's brand name

- **Options:** (a) flag every outside link without `_gl`; (b) keep a list of third-party sites to skip; (c) only judge domains whose name contains the site's brand label (acme.com, book.acme-booking.net).
- **Chose (c), keeping (b)'s short list as a backstop.** A live scan with (a) plus a skip list still flagged Spotify, ID.me and a help desk vendor. Cross-domain linking only helps on domains that run the same tags, which in practice means the business's own domains, and those usually carry its name. The cost is that a booking domain with an unrelated name is not checked. That is listed in the README limits.
- **Where it lives:** the scanner records every outside link it pressed; the rules decide which ones count. That kept old saved scans re-checkable with the new logic.

## 2026-12-04: Record which frame sent each request

- **Problem:** a Shopify custom pixel runs in a sandbox iframe and sends its own GA4 and Google Ads hits. Some of them report the real page address, so the page address alone can't tell them apart.
- **Options:** (a) use Google's `frm` parameter (2 means iframe); (b) record the requesting frame's URL in Playwright.
- **Chose (b).** `frm=2` is true for any iframe, not just Shopify sandboxes. The frame URL is exact. Old scans without it fall back to the page address.

## 2026-12-04: Pick the page's consent state the same way every time

- **Problem:** the same site gave different consent results on two loads, because the tool used whichever consent-carrying hit arrived first.
- **Chose:** ignore sandboxed hits, then rank the page's hits (consent mode active, most signals set, GA4 first, then by value) and take the top one. Same input, same answer.

## 2026-12-04: Read consent mode v2 from `gcd`, not only from the dataLayer

- **Options:** (a) look for `gtag('consent', 'default', ...)` in the dataLayer, as the starter did; (b) also decode the `gcd` value Google sends on every hit.
- **Chose (b).** Consent set by a Google Tag Manager template or a banner integration often never appears in the dataLayer, so (a) reports "consent mode missing" on sites that have it. `gcd` is what Google's tags actually applied, including `ad_user_data` and `ad_personalization`, which `gcs` does not carry. The dataLayer is still used when hits carry no `gcd`.
- **Source:** Google does not publish the `gcd` layout. Decoding follows Stape's open-source decoder ([stape-io/consent-parser-variable](https://github.com/stape-io/consent-parser-variable), commit 0a01887, November 30, 2026). Checked against values seen on three live sites and against a CMP vendor's published example (`13r3r3r3r5` = denied by default, then accepted).

## 2026-12-04: Count a click ID as saved only where Google Ads reads it

- **Problem:** the starter treated any storage containing the test gclid as "saved". On a live site a social proof widget stored the landing page address, which contains the gclid, and the tool reported the gclid as saved.
- **Chose:** Google storage means `_gcl_*` cookies (`_gcl_aw` for gclid, `_gcl_ag` for gbraid, `_gcl_gb` for wbraid) or `_gcl_ls` local storage. The site's own click ID cookies (for example a cookie named `gclid`) are reported separately as useful for form and CRM capture, because Google Ads tags don't read them.
- **Sources:** Google Tag Manager Help, "Conversion linker" (support.google.com/tagmanager/answer/7549390, read December 4, 2026) for `_gcl_*` cookies and `_gcl_ls`. The gbraid and wbraid cookie names come from the open-source google-tag-linker library's documentation (github.com/giovaniortolani/google-tag-linker), not from Google.

## 2026-12-04: Test gbraid and wbraid with a separate landing, not alongside gclid

- **Options:** (a) land with gclid, gbraid and wbraid together; (b) land with one Google click ID per scan, chosen by an option.
- **Chose (b).** Real ad clicks carry one of them, and a site's handling of one can depend on the others being absent. The default stays gclid. The forms check also flags lead forms that capture gclid but not gbraid or wbraid, which needs no extra visit.

## 2026-12-04: Thank-you checks only on pages marked as thank-you pages

- **Options:** (a) guess thank-you pages from the address (thank, success, confirm); (b) let the caller mark them.
- **Chose (b).** Guessing would run conversion checks on pages like /success-stories. Auditing a real thank-you page can also record a test conversion, so it should be a deliberate choice. `audit_tracking` takes `page_role: thank_you`; `compare_pages` takes `thank_you_urls`.
- **Known gap:** a GA4 key event built from a page_view rule in the GA4 admin is invisible from the browser. The fix text says so instead of hiding the check.

## 2026-12-04: Shopify gets its own handling in two checks

- `hardcoded_tags_no_gtm` is skipped on Shopify. Shopify stores get Google tags from Shopify's apps and Customer Events, and moving everything into Google Tag Manager is the wrong advice there.
- `ga4_sandbox_page_location` is new: custom pixels that send GA4 from the sandbox make GA4 record `/web-pixels@.../sandbox/...` as the page.

## 2026-12-04: Newsletter signups are not lead forms

- **Problem:** the click ID form checks flagged a footer newsletter signup on a store.
- **Chose:** a lead form has a contact field and at least two visible fields, and is not marked as a newsletter, subscribe or login form. A single email box is treated as a signup.

## 2026-12-04: Re-check saved scans instead of re-visiting real sites

- Every scan is a real visit in the site's analytics. The CLI can save the raw page-load record (`--save-scan`) and re-run the checks on it (`--from-scan`). Fixes were checked against saved scans; each live site got two page loads in total. Raw scans stay out of the repo because they include cookie values from the scan session.

## 2026-12-04: Fixtures run offline, one per real bug

- Every bug found on a live site has a fixture page that reproduces it, and each of those tests fails on the original starter code. Tests block every outside request, so they never send anything to Google or Meta.
- Checks that need a real domain name (cross-domain linking) load fixtures under a made-up address, `https://www.acme-shop.test`, served from local files by Playwright.

## 2026-12-04: Dependencies

- Playwright moved from a peer dependency to a normal one, so `npm install` is enough.
- zod moved to version 4 to clear a high-severity advisory in zod 3 (`npm audit` now reports 0). The MCP SDK supports both versions.

## 2026-12-04: Repository

- The code lives in its own portfolio repository.

## 2026-12-30: Bot-protected pages

- A dealer site behind Akamai served the headless browser a 403 "Access Denied" page, and the audit reported "no tracking found". The same page in a normal browser loads two Google Tag Manager containers, GA4, Google Ads and more.
- The audit now checks for a block first: a 401, 403, 429 or 503 status on the main page, or block-page wording (Akamai, Cloudflare, Imperva, HUMAN, DataDome, "Access Denied", robot checks) on a small page. When it finds one it reports only `page_blocked` and skips the other checks, since they would be judging the block page. `compare_pages` leaves blocked pages out of its missing-tag comparison.
- Wording only counts on a small page (under 6,000 characters of HTML and under 15 requests), and a bare "captcha" does not count, so a small tag-free contact page that says "protected by reCAPTCHA" still gets `no_tracking_found`. Few requests alone is not treated as a block, because a genuinely tag-free page can also load very little.
