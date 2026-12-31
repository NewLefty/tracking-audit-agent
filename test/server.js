// Local fixture server plus an offline request handler, shared by the browser tests.
// Every external request gets an empty reply, so nothing is sent to Google or Meta.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
// A made-up public address, served from the fixture files, for checks that need a real domain name.
export const FAKE_ORIGIN = 'https://www.acme-shop.test';

// Shopify custom pixels run at /web-pixels@.../sandbox/...; serve the sandbox fixture there.
function fixtureFile(pathname) {
  return path.join(fixtures, pathname.includes('/sandbox/') ? 'shopify-sandbox.html' : path.basename(pathname));
}

export async function startFixtureServer() {
  const server = http.createServer(async (req, res) => {
    const file = fixtureFile(new URL(req.url, 'http://x').pathname);
    try {
      const body = await readFile(file);
      // Practice block pages named blocked-403-*.html answer 403, like a bot wall.
      const status = path.basename(file).startsWith('blocked-403-') ? 403 : 200;
      res.writeHead(status, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/html' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const offline = async (route) => {
    const url = route.request().url();
    if (url.startsWith(origin)) return route.continue();
    if (url.startsWith(FAKE_ORIGIN + '/')) {
      const file = fixtureFile(new URL(url).pathname);
      const body = await readFile(file).catch(() => null);
      if (!body) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ status: 200, body, contentType: file.endsWith('.js') ? 'text/javascript' : 'text/html' });
    }
    const isScript = route.request().resourceType() === 'script';
    return route.fulfill({ status: isScript ? 200 : 204, body: '', contentType: isScript ? 'text/javascript' : 'text/plain' });
  };
  return { origin, offline, close: () => server.close() };
}
