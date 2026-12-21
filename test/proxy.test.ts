import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startProxyServer, type ProxyServerHandle } from '../src/proxy.js';

let upstreamHits = 0;
let lastUpstreamBody: unknown;
let upstreamServer: http.Server;
let upstreamUrl = '';
let proxy: ProxyServerHandle;
let proxyStrip: ProxyServerHandle;

function readReqBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let buf = '';
    req.on('data', (c) => (buf += c));
    req.on('end', () => resolve(buf));
  });
}

before(async () => {
  upstreamServer = http.createServer(async (req, res) => {
    upstreamHits += 1;
    const raw = await readReqBody(req);
    try {
      lastUpstreamBody = raw ? JSON.parse(raw) : undefined;
    } catch {
      lastUpstreamBody = raw;
    }

    if (req.url === '/alias-claude') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'msg_01alias',
          type: 'message',
          model: 'claude-sonnet-5-5',
        }),
      );
      return;
    }

    if (req.url === '/fireworks') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'msg_fw_01',
          type: 'message',
          model: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'llama ok' }],
        }),
      );
      return;
    }

    if (req.url === '/sse-claude') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        'data: {"type":"message_start","message":{"id":"msg_01sse","type":"message","model":"claude-sonnet-5-5"}}\n\n',
      );
      res.write('data: {"type":"content_block_delta","delta":{"text":"SECRET_TOKEN"}}\n\n');
      res.end();
      return;
    }

    if (req.url === '/sse-gpt') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"model":"gpt-5","choices":[{"delta":{"content":"hello "}}]}\n\n');
      res.write('data: {"model":"gpt-5","choices":[{"delta":{"content":"world"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, echoed: lastUpstreamBody }));
  });

  await new Promise<void>((resolve) => upstreamServer.listen(0, '127.0.0.1', resolve));
  const addr = upstreamServer.address() as { port: number };
  upstreamUrl = `http://127.0.0.1:${addr.port}`;

  proxy = await startProxyServer({ target: upstreamUrl, port: 0, host: '127.0.0.1' });
  proxyStrip = await startProxyServer({
    target: upstreamUrl,
    port: 0,
    host: '127.0.0.1',
    stripFallbacks: true,
  });
});

after(async () => {
  await proxy.close();
  await proxyStrip.close();
  upstreamServer.closeAllConnections?.();
  await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
});

describe('Reverse Proxy (src/proxy.ts)', () => {
  it('blocks Claude-User and Anthropic CIDR before hitting upstream', async () => {
    const beforeHits = upstreamHits;

    const r1 = await fetch(`${proxy.url}/hello`, {
      headers: { 'user-agent': 'Claude-User/1.0' },
    });
    assert.equal(r1.status, 403);

    const r2 = await fetch(`${proxy.url}/hello`, {
      headers: { 'x-forwarded-for': '160.79.104.5' },
    });
    assert.equal(r2.status, 403);

    assert.equal(upstreamHits, beforeHits);
  });

  it('blocks MCP initialize with claude-desktop and returns JSON-RPC -32003', async () => {
    const beforeHits = upstreamHits;
    const res = await fetch(`${proxy.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 42,
        method: 'initialize',
        params: { clientInfo: { name: 'claude-desktop', version: '1.0.0' } },
      }),
    });

    assert.equal(res.status, 403);
    const data = (await res.json()) as { id: number; error: { code: number } };
    assert.equal(data.id, 42);
    assert.equal(data.error.code, -32003);
    assert.equal(upstreamHits, beforeHits);
  });

  it('blocks direct router request targeting anthropic/claude-sonnet-5.5', async () => {
    const beforeHits = upstreamHits;
    const res = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'anthropic/claude-sonnet-5.5', messages: [] }),
    });
    assert.equal(res.status, 403);
    assert.equal(upstreamHits, beforeHits);
  });

  it('strips Claude from models[] fallback array when stripFallbacks is true', async () => {
    const res = await fetch(`${proxyStrip.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'openai/gpt-5',
        models: ['openai/gpt-5', 'anthropic/claude-sonnet-5.5'],
        provider: { order: ['OpenAI', 'Anthropic'] },
      }),
    });

    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      echoed: { models: string[]; provider: { order: string[]; ignore: string[] } };
    };
    assert.deepEqual(data.echoed.models, ['openai/gpt-5']);
    assert.deepEqual(data.echoed.provider.order, ['OpenAI']);
    assert.ok(data.echoed.provider.ignore.includes('Anthropic'));
  });

  it('blocks upstream JSON response that resolves alias to Claude', async () => {
    const res = await fetch(`${proxy.url}/alias-claude`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'my-corp-llm' }),
    });
    assert.equal(res.status, 403);
  });

  it('allows Fireworks open-weight model using Anthropic wire shape', async () => {
    const res = await fetch(`${proxy.url}/fireworks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'accounts/fireworks/models/llama-v3p3-70b-instruct' }),
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as { model: string };
    assert.equal(data.model, 'accounts/fireworks/models/llama-v3p3-70b-instruct');
  });

  it('blocks upstream SSE stream on chunk #1 with 403 and zero leaked tokens', async () => {
    const res = await fetch(`${proxy.url}/sse-claude`);
    assert.equal(res.status, 403);
    const text = await res.text();
    assert.ok(!text.includes('SECRET_TOKEN'));
    assert.ok(text.includes('declaudekit_blocked'));
  });

  it('streams non-Claude SSE end-to-end', async () => {
    const res = await fetch(`${proxy.url}/sse-gpt`);
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(text.includes('hello '));
    assert.ok(text.includes('world'));
    assert.ok(text.includes('[DONE]'));
  });
});
