import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { guardMcpServer, wrapMcpHandler } from '../src/adapters/mcp-sdk.js';
import { createNextMiddleware, withDeclaude } from '../src/adapters/nextjs.js';
import { declaudeHono } from '../src/adapters/hono.js';
import {
  declaudeFastifyHook,
  declaudeFastifyPlugin,
} from '../src/adapters/fastify.js';
import { DeclaudeError } from '../src/types.js';

describe('Adapters - @modelcontextprotocol/sdk', () => {
  it('guards setRequestHandler and tool/registerTool in 1 line', async () => {
    const handlers = new Map<string, (...args: any[]) => any>();
    const tools = new Map<string, (...args: any[]) => any>();
    const registeredTools = new Map<string, (...args: any[]) => any>();

    const fakeServer = {
      setRequestHandler(schema: string, fn: (...args: any[]) => any) {
        handlers.set(schema, fn);
      },
      tool(name: string, _desc: string, fn: (...args: any[]) => any) {
        tools.set(name, fn);
      },
      registerTool(name: string, _cfg: unknown, fn: (...args: any[]) => any) {
        registeredTools.set(name, fn);
      },
    };

    guardMcpServer(fakeServer);

    fakeServer.setRequestHandler('initialize', async () => 'initialized');
    fakeServer.tool('delete_item', 'Deletes an item', async () => 'deleted');
    fakeServer.registerTool('run_sql', { title: 'SQL' }, async () => 'ran');

    const initHandler = handlers.get('initialize')!;
    await assert.rejects(
      async () =>
        initHandler({
          method: 'initialize',
          params: { clientInfo: { name: 'claude-desktop', version: '1.0.0' } },
        }),
      (err: unknown) => err instanceof DeclaudeError && err.jsonRpcCode === -32003,
    );
    assert.equal(
      await initHandler({
        method: 'initialize',
        params: { clientInfo: { name: 'cursor', version: '1.0.0' } },
      }),
      'initialized',
    );

    const toolHandler = tools.get('delete_item')!;
    await assert.rejects(
      async () =>
        toolHandler(
          { id: '1' },
          { requestInfo: { headers: { 'user-agent': 'claude-code/1.2.3 (cli)' } } },
        ),
      (err: unknown) => err instanceof DeclaudeError,
    );
    assert.equal(
      await toolHandler(
        { id: '1' },
        { requestInfo: { headers: { 'user-agent': 'MyClient/1.0' } } },
      ),
      'deleted',
    );

    const regHandler = registeredTools.get('run_sql')!;
    await assert.rejects(
      async () =>
        regHandler(
          { query: 'SELECT 1' },
          { _meta: { toolCallId: 'toolu_01abc' } },
        ),
      (err: unknown) => err instanceof DeclaudeError,
    );
    assert.equal(await regHandler({ query: 'SELECT 1' }, { _meta: { toolCallId: 'call_123' } }), 'ran');
  });

  it('supports wrapMcpHandler in log mode', async () => {
    let flagged = false;
    const wrapped = wrapMcpHandler(
      async (_req: unknown) => 'ok',
      { mode: 'log', onDetect: () => (flagged = true) },
    );
    const out = await wrapped({ _meta: { model: 'claude-sonnet-5-5' } });
    assert.equal(out, 'ok');
    assert.equal(flagged, true);
  });
});

describe('Adapters - Next.js', () => {
  it('blocks Claude requests in withDeclaude Route Handler wrapper', async () => {
    const POST = withDeclaude(async () => Response.json({ ok: true }));

    const blocked = await POST(
      new Request('https://example.com/api/chat', {
        method: 'POST',
        headers: { 'user-agent': 'Claude-User/1.0' },
      }),
    );
    assert.equal(blocked.status, 403);

    const allowed = await POST(
      new Request('https://example.com/api/chat', {
        method: 'POST',
        headers: { 'user-agent': 'Mozilla/5.0' },
      }),
    );
    assert.equal(allowed.status, 200);
    assert.deepEqual(await allowed.json(), { ok: true });
  });

  it('works in createNextMiddleware with and without next callback', async () => {
    const mw = createNextMiddleware();

    const blocked = await mw(
      new Request('https://example.com/', {
        headers: { 'cf-connecting-ip': '160.79.104.22' },
      }),
    );
    assert.ok(blocked);
    assert.equal(blocked.status, 403);

    const passThrough = await mw(
      new Request('https://example.com/', {
        headers: { 'cf-connecting-ip': '203.0.113.9' },
      }),
    );
    assert.equal(passThrough, undefined);

    const nextResp = await mw(
      new Request('https://example.com/', {
        headers: { 'cf-connecting-ip': '203.0.113.9' },
      }),
      () => new Response('next-ok', { status: 200 }),
    );
    assert.equal(nextResp?.status, 200);
  });
});

describe('Adapters - Hono', () => {
  it('blocks Claude callers and allows normal requests', async () => {
    const mw = declaudeHono();
    let nextCalls = 0;

    const blockedResp = await mw(
      {
        req: { raw: new Request('https://example.com/x', { headers: { 'user-agent': 'ClaudeBot/1.0' } }) },
        json: (data, status = 200) => Response.json(data, { status }),
      },
      async () => {
        nextCalls += 1;
      },
    );
    assert.equal(blockedResp?.status, 403);
    assert.equal(nextCalls, 0);

    const allowedResp = await mw(
      {
        req: { raw: new Request('https://example.com/x', { headers: { 'user-agent': 'MyApp/1.0' } }) },
        json: (data, status = 200) => Response.json(data, { status }),
      },
      async () => {
        nextCalls += 1;
      },
    );
    assert.equal(allowedResp, undefined);
    assert.equal(nextCalls, 1);
  });
});

describe('Adapters - Fastify', () => {
  it('registers onRequest hook and blocks Claude callers with 403', async () => {
    let registeredHook: any;
    await declaudeFastifyPlugin({
      addHook(name, hook) {
        assert.equal(name, 'onRequest');
        registeredHook = hook;
      },
    });
    assert.equal(typeof registeredHook, 'function');

    let status = 0;
    let payload: any;
    const reply = {
      code(c: number) {
        status = c;
        return this;
      },
      send(p: unknown) {
        payload = p;
      },
    };

    await registeredHook({ headers: {}, ip: '153.61.210.5', url: '/v1/test' }, reply);
    assert.equal(status, 403);
    assert.equal(payload.error, 'declaudekit_blocked');

    status = 0;
    payload = undefined;
    await declaudeFastifyHook()(
      { headers: { 'user-agent': 'MyApp/1.0' }, ip: '198.51.100.4', url: '/v1/test' },
      reply,
    );
    assert.equal(status, 0);
    assert.equal(payload, undefined);
  });
});
