// Starts the MCP server the way Claude would (stdio) and checks its tools.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('MCP server lists its tools and refuses private addresses', async () => {
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['src/mcp-server.js'] }));
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ['audit_tracking', 'compare_pages', 'list_checks']);

    const checks = await client.callTool({ name: 'list_checks', arguments: {} });
    assert.match(checks.content[0].text, /ga4_duplicate_page_view/);

    const local = await client.callTool({ name: 'audit_tracking', arguments: { url: 'http://127.0.0.1:8080/' } });
    assert.equal(local.isError, true);
    for (const url of ['http://172.20.0.5/', 'http://[::1]:3000/', 'http://printer.local/']) {
      const r = await client.callTool({ name: 'audit_tracking', arguments: { url } });
      assert.equal(r.isError, true, url);
    }

    const audit = tools.find((t) => t.name === 'audit_tracking');
    assert.deepEqual(audit.inputSchema.properties.google_click_id.enum, ['gclid', 'gbraid', 'wbraid']);
    assert.deepEqual(audit.inputSchema.properties.page_role.enum, ['landing', 'thank_you']);
    const compare = tools.find((t) => t.name === 'compare_pages');
    assert.ok(compare.inputSchema.properties.thank_you_urls);
    const cmp = await client.callTool({
      name: 'compare_pages',
      arguments: { urls: ['http://10.0.0.1/'], thank_you_urls: ['http://10.0.0.1/thanks'] },
    });
    assert.equal(cmp.isError, true);

    const { prompts } = await client.listPrompts();
    assert.ok(prompts.some((p) => p.name === 'tracking_audit_report'));
  } finally {
    await client.close();
  }
});
