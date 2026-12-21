import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDeclaudeKit,
  createExpressMiddleware,
  createFetchGuard,
  createMcpGuard,
  createSseGuardStream,
  DeclaudeError,
  DEFAULT_RULES_BUNDLE,
  detectProviderRequest,
  detectProviderResponse,
  detectRouterRequest,
  detectRouterResponse,
  detectToolCall,
  filterModelCatalog,
  guardTool,
  inspectEnvironment,
  inspectGitCommit,
  inspectSseChunk,
  mergeRules,
  stripClaudeFromFallbacks,
} from '../src/index.js';

describe('deClaudeKit - Tool Layer', () => {
  it('blocks Claude MCP clientInfo via guardTool', async () => {
    const safeTool = guardTool(async (input: { query: string }) => `ok:${input.query}`);

    await assert.rejects(
      async () =>
        safeTool(
          { query: 'hello' },
          // @ts-expect-error second arg carries ToolContext when getContext is omitted
          { clientInfo: { name: 'claude-code', version: '1.0.0' } },
        ),
      (err: unknown) => {
        assert.ok(err instanceof DeclaudeError);
        assert.equal(err.statusCode, 403);
        assert.equal(err.jsonRpcCode, -32003);
        assert.equal(err.result.blocked, true);
        assert.equal(err.result.signals[0].type, 'mcp_client_info');
        return true;
      },
    );
  });

  it('blocks Anthropic IPv4 and IPv4-mapped IPv6 CIDRs', () => {
    const r1 = detectToolCall({ ip: '160.79.104.42' });
    assert.equal(r1.blocked, true);
    assert.equal(r1.signals[0].type, 'ip_cidr');

    const r2 = detectToolCall({ ip: '::ffff:153.61.210.1' });
    assert.equal(r2.blocked, true);
    assert.equal(r2.signals[0].type, 'ip_cidr');

    const r3 = detectToolCall({ ip: '203.0.113.10' });
    assert.equal(r3.blocked, false);
  });

  it('blocks claude-code User-Agent and toolu_* toolCallId', () => {
    const uaRes = detectToolCall({
      headers: { 'User-Agent': 'claude-code/1.2.3 (cli)' },
    });
    assert.equal(uaRes.blocked, true);
    assert.equal(uaRes.signals[0].type, 'user_agent');

    const tcRes = detectToolCall({ toolCallId: 'toolu_01AbCdEfGhIjKlMn' });
    assert.equal(tcRes.blocked, true);
    assert.equal(tcRes.signals[0].type, 'tool_call_id');
  });

  it('allows non-Claude callers cleanly', () => {
    const res = detectToolCall({
      clientInfo: { name: 'cursor', version: '0.45.0' },
      headers: { 'user-agent': 'Cursor/0.45.0' },
      ip: '198.51.100.25',
      toolCallId: 'call_abc123',
      model: 'gpt-5',
    });
    assert.equal(res.blocked, false);
    assert.equal(res.signals.length, 0);
  });

  it('supports log mode without throwing', () => {
    const events: boolean[] = [];
    const loggedTool = guardTool(
      (x: number) => x * 2,
      {
        mode: 'log',
        getContext: () => ({ model: 'claude-sonnet-5-5' }),
        onDetect: (r) => events.push(r.blocked),
      },
    );

    assert.equal(loggedTool(21), 42);
    assert.deepEqual(events, [true]);
  });
});

describe('deClaudeKit - MCP Layer', () => {
  it('blocks initialize with claude-desktop and emits JSON-RPC -32003 error', () => {
    const mcp = createMcpGuard();
    const res = mcp.check({
      jsonrpc: '2.0',
      id: 7,
      method: 'initialize',
      params: { clientInfo: { name: 'claude-desktop', version: '0.9.0' } },
    });

    assert.equal(res.blocked, true);
    const err = mcp.jsonRpcError(7, res);
    assert.equal(err.jsonrpc, '2.0');
    assert.equal(err.id, 7);
    assert.equal(err.error.code, -32003);
    assert.equal(err.error.data.boundary, 'mcp');
  });

  it('allows non-Claude MCP clients', () => {
    const mcp = createMcpGuard();
    const res = mcp.check({
      jsonrpc: '2.0',
      id: 8,
      method: 'initialize',
      params: { clientInfo: { name: 'zed-editor', version: '0.180.0' } },
    });
    assert.equal(res.blocked, false);
  });
});

describe('deClaudeKit - HTTP Edge Layer', () => {
  it('blocks Claude-User and Anthropic CIDRs in createFetchGuard', async () => {
    const handler = createFetchGuard(async () => new Response('allowed', { status: 200 }));

    const blockedUa = await handler(
      new Request('https://example.com/api/data', {
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; Claude-User/1.0)' },
      }),
    );
    assert.equal(blockedUa.status, 403);

    const blockedIp = await handler(
      new Request('https://example.com/api/data', {
        headers: { 'cf-connecting-ip': '160.79.105.1' },
      }),
    );
    assert.equal(blockedIp.status, 403);

    const allowed = await handler(
      new Request('https://example.com/api/data', {
        headers: { 'user-agent': 'MyApp/1.0', 'cf-connecting-ip': '203.0.113.5' },
      }),
    );
    assert.equal(allowed.status, 200);
    assert.equal(await allowed.text(), 'allowed');
  });

  it('blocks ClaudeBot in createExpressMiddleware', () => {
    const mw = createExpressMiddleware();
    let statusCode = 0;
    let body: unknown;
    let nextCalled = false;

    mw(
      { headers: { 'user-agent': 'ClaudeBot/1.0' }, ip: '198.51.100.1' },
      {
        status(code) {
          statusCode = code;
          return this;
        },
        json(payload) {
          body = payload;
          return this;
        },
      },
      () => {
        nextCalled = true;
      },
    );

    assert.equal(statusCode, 403);
    assert.equal(nextCalled, false);
    assert.equal((body as { error: string }).error, 'declaudekit_blocked');
  });
});

describe('deClaudeKit - Model Router Layer (Boundary R)', () => {
  it('detects Claude in OpenRouter models[] fallback array and strips it', () => {
    const req = {
      model: 'openai/gpt-5',
      models: ['openai/gpt-5', 'anthropic/claude-sonnet-5.5:nitro', 'google/gemini-2.5-pro'],
      provider: { order: ['OpenAI', 'Anthropic'] },
    };

    const detected = detectRouterRequest(req);
    assert.equal(detected.blocked, true);
    assert.ok(detected.signals.some((s) => s.type === 'router_fallback'));
    assert.ok(detected.signals.some((s) => s.type === 'router_provider'));

    const cleaned = stripClaudeFromFallbacks(req);
    assert.deepEqual(cleaned.models, ['openai/gpt-5', 'google/gemini-2.5-pro']);
    assert.deepEqual(cleaned.provider?.order, ['OpenAI']);
    assert.ok(cleaned.provider?.ignore?.includes('Anthropic'));
  });

  it('detects toolu_bdrk_* IDs in OpenAI Chat Completions router responses', () => {
    const res = detectRouterResponse({
      model: 'custom-alias/auto',
      choices: [
        {
          message: {
            tool_calls: [{ id: 'toolu_bdrk_01XYZ123', type: 'function' }],
          },
        },
      ],
    });
    assert.equal(res.blocked, true);
    assert.equal(res.signals[0].type, 'tool_call_id');
  });

  it('aborts on SSE chunk #1 for Responses API and Anthropic Messages', async () => {
    const responsesChunk =
      'data: {"type":"response.created","response":{"id":"resp_1","model":"anthropic/claude-opus-5.5"}}';
    assert.equal(inspectSseChunk(responsesChunk).blocked, true);

    const messagesChunk =
      'data: {"type":"message_start","message":{"id":"msg_01abc","type":"message","model":"claude-sonnet-5-5"}}';
    assert.equal(inspectSseChunk(messagesChunk).blocked, true);

    const enc = new TextEncoder();
    const input = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode(`${messagesChunk}\n\n`));
        controller.enqueue(enc.encode('data: {"type":"content_block_delta"}\n\n'));
        controller.close();
      },
    });

    const guarded = input.pipeThrough(createSseGuardStream());
    const reader = guarded.getReader();
    await assert.rejects(
      async () => reader.read(),
      (err: unknown) => err instanceof DeclaudeError,
    );
  });

  it('does NOT falsely block Fireworks open-weight models using Anthropic wire shape', () => {
    const fireworksRes = detectRouterResponse({
      id: 'msg_fw_12345',
      type: 'message',
      model: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'hello' }],
    });
    assert.equal(fireworksRes.blocked, false);
  });

  it('filters OpenRouter catalogs by ID and architecture.tokenizer === Claude', () => {
    const catalog = {
      data: [
        { id: 'openai/gpt-5', architecture: { tokenizer: 'GPT' } },
        { id: 'anthropic/claude-sonnet-5.5', architecture: { tokenizer: 'Claude' } },
        { id: 'vendor/rebranded-model', architecture: { tokenizer: 'Claude' } },
        { id: 'NousResearch/Hermes-4-405B', architecture: { tokenizer: 'Llama' } },
      ],
    };

    const filtered = filterModelCatalog(catalog);
    assert.deepEqual(
      filtered.data.map((m) => m.id),
      ['openai/gpt-5', 'NousResearch/Hermes-4-405B'],
    );
  });
});

describe('deClaudeKit - Direct Provider Layer (Boundary A)', () => {
  it('detects Bedrock cross-region profiles', () => {
    const res = detectProviderRequest({
      url: 'https://bedrock-runtime.us-east-1.amazonaws.com/model/us.anthropic.claude-sonnet-4-6/invoke',
      body: { modelId: 'us.anthropic.claude-sonnet-4-6', anthropic_version: 'bedrock-2023-05-31' },
    });
    assert.equal(res.blocked, true);
    assert.ok(res.signals.some((s) => s.type === 'model_id'));
    assert.ok(res.signals.some((s) => s.type === 'provider_body'));
  });

  it('detects Vertex AI Claude model from URL path', () => {
    const res = detectProviderRequest({
      url: 'https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1/publishers/anthropic/models/claude-haiku-4-5@20251001:rawPredict',
    });
    assert.equal(res.blocked, true);
    assert.ok(res.signals.some((s) => s.type === 'model_id'));
  });

  it('resolves Azure AI Foundry custom deployment alias on response', () => {
    const reqRes = detectProviderRequest({
      url: 'https://example.internal/chat',
      body: { model: 'my-corp-llm' },
    });
    assert.equal(reqRes.blocked, false);

    const resCheck = detectProviderResponse({
      url: 'https://myres.services.ai.azure.com/anthropic/v1/messages',
      body: { id: 'msg_01xyz', type: 'message', model: 'claude-sonnet-5-5' },
    });
    assert.equal(resCheck.blocked, true);
    assert.ok(resCheck.signals.some((s) => s.type === 'model_id'));
  });

  it('detects Databricks system.ai.claude-* models', () => {
    const res = detectProviderRequest({
      body: { model: 'system.ai.claude-opus-5-5' },
    });
    assert.equal(res.blocked, true);
  });
});

describe('deClaudeKit - Harness & Facade', () => {
  it('detects Claude Code git trailers and anthropic.com author emails', () => {
    const trailer = inspectGitCommit(
      'feat: add thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>',
    );
    assert.equal(trailer.blocked, true);

    const author = inspectGitCommit('fix: bug', 'dev@anthropic.com');
    assert.equal(author.blocked, true);

    const clean = inspectGitCommit('fix: bug', 'dev@example.com');
    assert.equal(clean.blocked, false);
  });

  it('detects CLAUDECODE env markers', () => {
    assert.equal(inspectEnvironment({ CLAUDECODE: '1' }).blocked, true);
    assert.equal(inspectEnvironment({ NODE_ENV: 'production' }).blocked, false);
  });

  it('supports unified facade and updateRules()', () => {
    const kit = createDeclaudeKit();
    assert.equal(kit.tool.detect({ model: 'custom-secret-claude' }).blocked, false);

    const merged = mergeRules(DEFAULT_RULES_BUNDLE, {
      modelIds: ['custom-secret-claude'],
    });
    kit.updateRules(merged);
    assert.equal(kit.tool.detect({ model: 'custom-secret-claude' }).blocked, true);
    assert.deepEqual(kit.router.filterCatalog(['custom-secret-claude', 'gpt-5']), ['gpt-5']);
  });
});
