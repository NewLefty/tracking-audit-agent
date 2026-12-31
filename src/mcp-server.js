#!/usr/bin/env node
// MCP server: lets Claude (Claude Code, Claude Desktop, or any MCP client)
// run tracking audits as a tool and write the report itself.
// Read-only: it loads public pages like a visitor and changes nothing.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { auditUrl } from './audit.js';
import { toMarkdown } from './report.js';
import { CHECKS } from './rules.js';
import { comparePages } from './compare.js';

const server = new McpServer({ name: 'tracking-audit', version: '0.2.0' });

function checkUrl(raw) {
  const u = new URL(raw);
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https URLs can be audited.');
  if (/^(localhost$|127\.|10\.|0\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[)|\.(local|internal|localhost)$/.test(u.hostname)) {
    throw new Error('Private and local addresses are not audited by the MCP tool.');
  }
  return u.toString();
}

server.registerTool(
  'audit_tracking',
  {
    title: 'Audit a page\'s tracking setup',
    description:
      'Loads one public web page in a headless browser as a first-time visitor arriving from an ad (a test Google click ID and fbclid on the URL) and reports Google Tag Manager containers, GA4 events, Google Ads tags, Meta pixel events, consent mode v2 as Google tags report it (gcd), consent banners, click ID storage, cross-domain link decoration and form click ID capture. Returns findings ranked by severity, each with evidence and a fix, plus what is working and the limits of the scan. If the site\'s bot protection blocks the headless browser, it returns a page_blocked finding instead of tracking findings: then say tracking could not be checked, not that it is missing. Takes 10 to 30 seconds. The visit appears in the site\'s analytics as an ad visit.',
    inputSchema: {
      url: z.string().url().describe('Public page to audit, for example a landing page that receives ad traffic'),
      wait_seconds: z.number().min(0).max(20).optional().describe('Extra seconds to wait for late tags (default 4)'),
      google_click_id: z
        .enum(['gclid', 'gbraid', 'wbraid'])
        .optional()
        .describe('Which Google click ID to land with (default gclid). Use gbraid or wbraid to test iOS ad clicks.'),
      page_role: z
        .enum(['landing', 'thank_you'])
        .optional()
        .describe('Set thank_you for a lead or order confirmation page to check that conversions fire. Only on sites you own or may test: it can record a test conversion.'),
    },
  },
  async ({ url, wait_seconds, google_click_id, page_role }) => {
    try {
      const result = await auditUrl(checkUrl(url), {
        waitMs: (wait_seconds ?? 4) * 1000,
        googleClickId: google_click_id ?? 'gclid',
        pageRole: page_role ?? 'landing',
      });
      return {
        content: [
          { type: 'text', text: toMarkdown(result) },
          { type: 'text', text: 'Raw result JSON:\n' + JSON.stringify(result, null, 2) },
        ],
      };
    } catch (err) {
      return { isError: true, content: [{ type: 'text', text: `Audit failed: ${err.message}` }] };
    }
  },
);

server.registerTool(
  'compare_pages',
  {
    title: 'Audit several pages and compare',
    description:
      'Runs audit_tracking on 2 to 5 pages of the same site (for example home, a landing page and the thank-you page) and returns a side-by-side summary of containers, GA4 IDs, Google Ads accounts, pixels and findings, plus cross-page findings: tags missing on some pages, and thank-you pages that send no conversion (key event) to GA4, Google Ads or Meta. Mark confirmation pages in thank_you_urls; auditing them can record a test conversion, so only do it on sites you own or may test.',
    inputSchema: {
      urls: z.array(z.string().url()).min(1).max(5).describe('Pages to audit'),
      thank_you_urls: z.array(z.string().url()).max(4).optional().describe('Lead or order confirmation pages, audited with thank-you checks'),
    },
  },
  async ({ urls, thank_you_urls = [] }) => {
    try {
      const pages = [
        ...urls.map((u) => ({ url: checkUrl(u), role: 'landing' })),
        ...thank_you_urls.map((u) => ({ url: checkUrl(u), role: 'thank_you' })),
      ];
      if (pages.length < 2 || pages.length > 5) throw new Error('Give 2 to 5 pages in total.');
      const out = await comparePages(pages);
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
    } catch (err) {
      return { isError: true, content: [{ type: 'text', text: `Compare failed: ${err.message}` }] };
    }
  },
);

server.registerTool(
  'list_checks',
  {
    title: 'List the audit checks',
    description: 'Lists every check the audit runs, with its severity and the fix it recommends.',
    inputSchema: {},
  },
  async () => ({
    content: [
      {
        type: 'text',
        text: CHECKS.map((c) => `- ${c.id} (${c.severity}): ${c.title}. Fix: ${c.fix}`).join('\n'),
      },
    ],
  }),
);

server.registerPrompt(
  'tracking_audit_report',
  {
    title: 'Write a client-ready tracking audit',
    description: 'Audits a URL and writes a plain-English report for a marketing manager.',
    argsSchema: { url: z.string() },
  },
  ({ url }) => ({
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: `Run audit_tracking on ${url}. Then write a short audit for a marketing manager who is not technical: a two-sentence summary of how much they can trust their conversion data, the top three fixes in order of impact on ad attribution with why each matters in money terms, then what is already working. Only state what the audit evidence shows, and include its limits at the end.`,
        },
      },
    ],
  }),
);

await server.connect(new StdioServerTransport());
