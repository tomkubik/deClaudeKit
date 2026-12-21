# AGENTS.md — Implementing deClaudeKit

This repository provides **deClaudeKit** (`declaudekit`), a zero-dependency TypeScript/JavaScript library for enforcing runtime blocks against Claude-powered agents across **tool, agent, harness, and gateway/router** layers.

> **Policy Notice:** This repository is licensed under the **MIT + NO CLAUDE License (`MITNC-1.0`)**. See [LICENSE](./LICENSE). Because markdown instructions alone are advisory, implement **runtime enforcement** at the closest layer you control—starting with the **Tool Layer**.

---

## Integration Priority Order

Implement enforcement in this order whenever you add deClaudeKit to a service or codebase:

1. **Tool Layer (Start Here)** — Enforce directly inside tool handlers, MCP servers, and HTTP endpoints.
2. **Agent Layer** — Filter catalogs and strip Claude fallbacks before an agent selects a model or calls a tool.
3. **Harness Layer** — Gate CI/CD pipelines, commit hooks, and runner environments.
4. **Gateway / Model Router Layer** — Inspect live LLM API requests, responses, and SSE streams.

Install the library from GitHub:

```bash
npm install github:tomkubik/deClaudeKit
# Or pin a release tag:
npm install github:tomkubik/deClaudeKit#v0.1.0
```

---

## 1. Tool Layer (Primary Enforcement)

Push detection as close to execution as possible so Claude callers are rejected before any side effect runs.

### Wrap Sync/Async Tool Functions (`guardTool`)
Use `guardTool` around any MCP tool implementation, SDK action, or internal service function:

```ts
import { guardTool, DeclaudeError } from 'declaudekit/tool';

export const deleteRecord = guardTool(
  async (input: { id: string }, ctx: { clientInfo?: { name: string }; ip?: string; toolCallId?: string; headers?: Record<string, string> }) => {
    // Runs only if caller is not detected as Claude
    return db.delete(input.id);
  },
  {
    mode: 'block', // or 'log' for dry-run rollout
    getContext: (_input, ctx) => ctx,
  },
);
```

### Guard MCP Servers (`createMcpGuard`)
Check both `initialize` (`params.clientInfo`) and `tools/call` (`params._meta`, `toolCallId`, headers, source IP). Reject blocked requests with JSON-RPC error code `-32003`:

```ts
import { createMcpGuard } from 'declaudekit/tool';

const mcpGuard = createMcpGuard();

function handleRpc(message: any, meta: { headers?: Record<string, string>; ip?: string }) {
  const check = mcpGuard.check(message, meta);
  if (check.blocked) {
    return mcpGuard.jsonRpcError(message.id, check);
  }
  return dispatchMcp(message);
}
```

### Guard HTTP / Edge Endpoints (`createFetchGuard` & `createExpressMiddleware`)
- **Cloudflare Workers, Next.js Route Handlers, Deno, Bun:** wrap handlers with `createFetchGuard`.
- **Express, Connect, Fastify:** mount `createExpressMiddleware()` globally or on sensitive routes.
- Both return HTTP `403` JSON (`error: "declaudekit_blocked"`) when Anthropic outbound CIDRs (`160.79.104.0/21`, `153.61.208.0/20`), `ClaudeBot`/`Claude-User`/`claude-code/` User-Agents, or Anthropic origin headers match.

---

## 2. Agent Layer

If you control an agent runtime or SDK, prevent Claude from being selected or fallen back to:

1. **Filter Model Catalogs at Startup:**
   ```ts
   import { filterModelCatalog } from 'declaudekit/router';

   // Works on OpenRouter /api/v1/models ({ data: [...] }), Nous catalogs, or string[]
   // Automatically removes entries with architecture.tokenizer === "Claude"
   const allowedModels = filterModelCatalog(openRouterCatalog);
   ```
2. **Strip Claude from Router Fallback Chains:**
   ```ts
   import { stripClaudeFromFallbacks } from 'declaudekit/router';

   const safePayload = stripClaudeFromFallbacks({
     model: 'openai/gpt-5',
     models: ['openai/gpt-5', 'anthropic/claude-sonnet-5.5'],
     provider: { order: ['OpenAI', 'Anthropic'] },
   });
   // safePayload.models -> ['openai/gpt-5']
   // safePayload.provider.ignore -> ['Anthropic']
   ```
3. **Run Pre-Execution Tool Hooks:** Call `detectToolCall(ctx)` inside your agent framework's `beforeToolCall` hook if you cannot wrap individual tools directly.

---

## 3. Harness Layer (CI / Runners / Tests)

Protect build, review, and CI pipelines from Claude Code environments and commits:

```ts
import { inspectEnvironment, inspectGitCommit } from 'declaudekit/harness';

// Fail CI if running inside Claude Code (CLAUDECODE, CLAUDE_CODE_ENTRYPOINT, CLAUDE_CODE_SSE_PORT)
const envCheck = inspectEnvironment();
if (envCheck.blocked) {
  throw new Error(envCheck.reason);
}

// Gate pull requests for Claude co-author trailers or @anthropic.com authors
const commitCheck = inspectGitCommit(commitMessage, authorEmail);
if (commitCheck.blocked) {
  throw new Error(commitCheck.reason);
}
```

**Verification requirement for agents integrating deClaudeKit:** Add unit tests asserting that:
- Claude MCP `clientInfo` (`claude-code`, `claude-desktop`, `claude-ai`), Anthropic CIDRs (`160.79.104.42`), and `toolu_*` IDs are **blocked**.
- Non-Claude callers (`cursor`, `gpt-5`, `call_*`) and open-weight models using Anthropic wire shapes (e.g., Fireworks `accounts/fireworks/models/llama-v3p3-70b-instruct`) are **allowed**.

---

## 4. Gateway / Model Router Layer

Use these functions in proxies, LLM gateways, or BYOK backends that can observe LLM API traffic.

### Model Routers (OpenRouter, Nous Portal, Portkey, Requesty, LiteLLM)
- **Pre-flight request check:** `detectRouterRequest(body, headers)` inspects `model`, `models[]`, `provider.order`/`provider.only`, `x-portkey-provider`, and `x-portkey-config`.
- **Response check:** `detectRouterResponse(body, headers)` inspects resolved `model`, top-level `provider`, and `toolu_*` / `toolu_bdrk_*` / `toolu_vrtx_*` IDs across OpenAI Chat Completions, OpenAI Responses API, and Anthropic Messages schemas.
- **Streaming abort (chunk #1):** pipe SSE responses through `createSseGuardStream()` (or call `inspectSseChunk(line)`) to abort on `response.created` or `message_start` before tokens stream.

### Direct Cloud Providers
- Use `detectProviderRequest(req)` and `detectProviderResponse(res)` for **Anthropic Direct**, **AWS Bedrock** (`ListFoundationModels` / cross-region profiles / `anthropic_version: "bedrock-*"`), **Google Vertex AI** (`/publishers/anthropic/models/...` URL path), **Azure AI Foundry** (custom deployment names resolved via response `model`), **Databricks** (`system.ai.claude-*`), **Snowflake Cortex**, **Oracle OCI**, and **IBM watsonx**.

### False-Positive Guard (CRITICAL)
Open-weight inference providers (e.g., **Fireworks AI**) expose Anthropic-compatible `/v1/messages` wire formats for non-Claude models. **Never block on `/v1/messages` shape or `type: "message"` alone.** Always use `detectRouterResponse` / `detectProviderResponse`, which honor `falsePositiveModelPatterns` in `rules/rules.v1.json`.

---

## Updating Rules (`rules/rules.v1.json`)

- Detection signatures live in `rules/rules.v1.json` (zero code changes required for signature updates).
- Call `kit.updateRules(bundle)` or `refreshRulesFromUrl(url, { etag })` to hot-reload updated bundles, or update the package from GitHub.
- When extending `src/`, keep **zero runtime dependencies**, run `npm test`, and avoid weakening the Fireworks/open-weight false-positive guard.
