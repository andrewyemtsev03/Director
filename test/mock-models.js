// Stand-in models for testing. The real Claude and ChatGPT CLIs talk to this instead of the internet,
// so everything except the thinking itself is the real thing.
import http from 'node:http';

export function startMock(brain) {
  const seen = []; let n = 0;
  const server = http.createServer((req, res) => {
    const parts = []; req.on('data', (c) => parts.push(c)); req.on('end', async () => {
      const url = req.url.split('?')[0]; let body = {};
      if (++n > 3000) return res.writeHead(500).end(); // a test gone wrong
      try { body = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch {}
      try {
        if (url.endsWith('/v1/messages/count_tokens')) return res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":10}');
        if (url.endsWith('/v1/messages')) return await anthropic(body, res);
        if (url.endsWith('/v1/responses')) return await openai(body, res);
        res.writeHead(url.endsWith('/models') ? 200 : 404, { 'content-type': 'application/json' }).end(url.endsWith('/models') ? '{"data":[],"models":[]}' : '{}');
      } catch (e) { console.error('mock', e); res.writeHead(500).end(); }
    });
  });
  const T = (c) => typeof c === 'string' ? c : (c || []).map((x) => x.text ?? x.output_text ?? (x.type === 'image' || x.type === 'input_image' ? '[image]' : '')).join('');

  async function anthropic(b, res) {
    const system = T(b.system); const log = [];
    for (const m of b.messages) for (const c of typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content) {
      if (c.type === 'text') log.push({ role: m.role, text: c.text });
      if (c.type === 'tool_use') log.push({ role: 'call', name: c.name, args: c.input });
      if (c.type === 'tool_result') log.push({ role: 'result', text: T(c.content), error: !!c.is_error });
    }
    const tools = (b.tools || []).map((t) => t.name);
    seen.push({ engine: 'claude', system, tools, model: b.model });
    const small = !tools.length;
    const out = small ? { text: /<severity>/.test(JSON.stringify(b.messages)) ? '<thinking>fine</thinking><severity>5</severity>' : 'ok' } : await brain({ engine: 'claude', system, log, tools });
    if (out.http) return res.writeHead(out.http, { 'content-type': 'application/json', ...(out.headers || {}) }).end(JSON.stringify({ type: 'error', error: { type: out.type || 'api_error', message: out.message } }));
    const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const id = `msg_${Math.random().toString(36).slice(2)}`;
    const blocks = [...(out.text ? [{ type: 'text', text: out.text }] : []), ...(out.calls || []).map((c) => ({ type: 'tool_use', id: `toolu_${Math.random().toString(36).slice(2)}`, name: c.name, input: c.args }))];
    const stop = out.calls?.length ? 'tool_use' : 'end_turn';
    if (!b.stream) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id, type: 'message', role: 'assistant', model: b.model, content: blocks, stop_reason: stop, stop_sequence: null, usage }));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const ev = (type, o) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
    ev('message_start', { message: { id, type: 'message', role: 'assistant', model: b.model, content: [], stop_reason: null, stop_sequence: null, usage } });
    blocks.forEach((c, i) => {
      ev('content_block_start', { index: i, content_block: c.type === 'text' ? { type: 'text', text: '' } : { ...c, input: {} } });
      if (c.type === 'text') for (const w of c.text.match(/.{1,12}/gs) || []) ev('content_block_delta', { index: i, delta: { type: 'text_delta', text: w } });
      else ev('content_block_delta', { index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(c.input) } });
      ev('content_block_stop', { index: i });
    });
    ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 20 } }); ev('message_stop', {}); res.end();
  }

  async function openai(b, res) {
    const log = [];
    let system = b.instructions || '', searched = false, found = '';
    for (const m of Array.isArray(b.input) ? b.input : [{ role: 'user', content: b.input }]) {
      if (m.type === 'function_call' || m.type === 'custom_tool_call') log.push({ role: 'call', name: (m.namespace || '') + m.name, args: m.arguments || m.input });
      else if (m.type === 'function_call_output' || m.type === 'custom_tool_call_output') log.push({ role: 'result', text: typeof m.output === 'string' ? m.output : T(m.output) });
      else if (m.type === 'tool_search_call') searched = true;
      else if (m.type === 'tool_search_output') found = JSON.stringify(m.tools);
      else if (m.role === 'developer' || m.role === 'system') system += '\n' + T(m.content);
      else if (m.role) log.push({ role: m.role, text: T(m.content), images: Array.isArray(m.content) ? m.content.filter((c) => c.type === 'input_image').length : 0 });
    }
    const tools = (b.tools || []).flatMap((t) => t.type === 'namespace' ? (t.tools || []).map((x) => `${t.name}${x.name}`) : [t.name || t.type]);
    seen.push({ engine: 'codex', system, tools, raw: b.tools, model: b.model });
    let out = await brain({ engine: 'codex', system, log, tools, raw: b.tools, found });
    // Like the real models: tools from MCP servers have to be looked up before the first use.
    if (!searched && out.calls?.some((c) => c.namespace)) out = { items: [{ type: 'tool_search_call', id: 'ts_1', call_id: `call_ts${Date.now()}`, execution: 'client', status: 'completed', arguments: { query: 'studio', limit: 40 } }] };
    if (out.http) return res.writeHead(out.http, { 'content-type': 'application/json', ...(out.headers || {}) }).end(JSON.stringify({ error: { type: out.type, message: out.message, ...(out.extra || {}) } }));
    const id = `resp_${Math.random().toString(36).slice(2)}`;
    const items = [...(out.text ? [{ type: 'message', role: 'assistant', id: `m_${id}`, status: 'completed', content: [{ type: 'output_text', text: out.text, annotations: [] }] }] : []), ...(out.items || []),
      ...(out.calls || []).map((c) => c.custom ? { type: 'custom_tool_call', id: `c_${Math.random().toString(36).slice(2)}`, call_id: `call_${Math.random().toString(36).slice(2)}`, name: c.name, input: c.args, status: 'completed' }
        : { type: 'function_call', id: `f_${Math.random().toString(36).slice(2)}`, call_id: `call_${Math.random().toString(36).slice(2)}`, name: c.name, ...(c.namespace ? { namespace: c.namespace } : {}), arguments: JSON.stringify(c.args), status: 'completed' })];
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const ev = (type, o) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
    ev('response.created', { response: { id, status: 'in_progress' } });
    items.forEach((item, i) => { ev('response.output_item.added', { output_index: i, item: item.type === 'message' ? { ...item, content: [], status: 'in_progress' } : item }); ev('response.output_item.done', { output_index: i, item }); });
    ev('response.completed', { response: { id, status: 'completed', output: items, usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 0 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 120 } } }); res.end();
  }
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ port: server.address().port, seen, close: () => server.close() })));
}
