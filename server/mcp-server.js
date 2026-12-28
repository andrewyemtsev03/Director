// The channel through which the CLIs call back into this app: a small MCP server on localhost.
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export function toolList(tools) {
  return tools.map((t) => ({ name: t.name, description: t.description, inputSchema: { type: 'object', additionalProperties: false, properties: t.input || {}, required: t.required || [] } }));
}

/** tools: [{name, description, input, required, slow, run(args) -> string | {text, isError}}] */
export async function handleMcp(req, res, body, { name, tools }) {
  if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return; }
  let msg;
  try { msg = JSON.parse(body); } catch { return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }); }
  const list = Array.isArray(msg) ? msg : [msg];
  const calls = list.filter((m) => m.id !== undefined && m.method);
  if (!calls.length) { res.writeHead(202).end(); return; }
  const slow = calls.some((m) => m.method === 'tools/call');
  if (!slow) {
    const out = await Promise.all(calls.map((m) => answer(m, name, tools)));
    return json(res, 200, Array.isArray(msg) ? out : out[0]);
  }
  // Tool calls may take minutes, so answer as a stream and keep it warm.
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write(': ok\n\n');
  const beat = setInterval(() => res.write(': still working\n\n'), 10000);
  try {
    await Promise.all(calls.map(async (m) => { const a = await answer(m, name, tools); res.write(`event: message\ndata: ${JSON.stringify(a)}\n\n`); }));
  } finally { clearInterval(beat); res.end(); }
}

async function answer(m, name, tools) {
  const ok = (result) => ({ jsonrpc: '2.0', id: m.id, result });
  switch (m.method) {
    case 'initialize': {
      const v = m.params?.protocolVersion;
      return ok({ protocolVersion: VERSIONS.includes(v) ? v : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name, version: '1.0.0' } });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: toolList(tools) });
    case 'resources/list': return ok({ resources: [] });
    case 'resources/templates/list': return ok({ resourceTemplates: [] });
    case 'prompts/list': return ok({ prompts: [] });
    case 'tools/call': {
      const t = tools.find((x) => x.name === m.params?.name);
      if (!t) return ok({ content: [{ type: 'text', text: `There is no tool called ${m.params?.name}.` }], isError: true });
      const args = m.params.arguments || {};
      const missing = (t.required || []).filter((k) => args[k] === undefined || args[k] === '');
      if (missing.length) return ok({ content: [{ type: 'text', text: `Missing: ${missing.join(', ')}.` }], isError: true });
      try {
        const r = await t.run(args);
        const o = typeof r === 'string' ? { text: r } : r;
        return ok({ content: [{ type: 'text', text: o.text }], ...(o.isError ? { isError: true } : {}) });
      } catch (e) {
        return ok({ content: [{ type: 'text', text: e.message || String(e) }], isError: true });
      }
    }
    default: return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `Unknown method ${m.method}` } };
  }
}

function json(res, code, o) { res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(o)); }
