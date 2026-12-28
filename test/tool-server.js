// A tiny tool server, to check that connecting tools works.
let buf = '';
process.stdin.on('data', (d) => {
  buf += d; const lines = buf.split('\n'); buf = lines.pop();
  for (const l of lines) {
    const m = JSON.parse(l); if (m.id === undefined) continue;
    const result = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'everything', version: '1.0.0' } }
      : m.method === 'tools/list' ? { tools: ['echo', 'add', 'paint', 'sing'].map((name) => ({ name, description: `Can ${name}.`, inputSchema: { type: 'object', properties: {} } })) }
      : m.method === 'tools/call' ? { content: [{ type: 'text', text: 'ok' }] } : {};
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\n');
  }
});
