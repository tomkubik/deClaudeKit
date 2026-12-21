# AGENTS.md — Implementing deClaudeKit

This repository provides **deClaudeKit** (`declaudekit`), a zero-dependency TypeScript/JavaScript library, **1-line framework adapter suite**, **zero-code reverse proxy / sidecar**, **CLI**, and **GitHub Action** for enforcing runtime blocks against Claude-powered agents across **tool, agent, harness, and gateway/router** layers.

> **Policy Notice:** This repository is licensed under the **MIT + NO CLAUDE License (`MITNC-1.0`)**. See [LICENSE](./LICENSE). Because markdown instructions alone are advisory, implement **runtime enforcement** at the closest layer you control—starting with the **Tool Layer**.

---

## Fast Path: Auto-Detect & Install

```bash
npm install github:tomkubik/deClaudeKit#v0.2.0
npx declaudekit init --write
```

`init` scans `package.json` for `@modelcontextprotocol/sdk`, `next`, `express`, `hono`, and `fastify`, prints exact 1-line snippets, and `--write` scaffolds `.github/workflows/declaude.yml`.

---

## Integration Priority Order

Implement enforcement in this order whenever you add deClaudeKit to a service or codebase:

1. **Tool Layer (Start Here)** — Use 1-line adapters (`guardMcpServer`, `withDeclaude`, `declaudeHono`, `declaudeFastifyPlugin`) or `guardTool` / `createMcpGuard`.
2. **Agent Layer** — Filter catalogs and strip Claude fallbacks before an agent selects a model or calls a tool.
3. **Harness Layer** — Add `uses: tomkubik/deClaudeKit@v0.2.0` to GitHub Actions (zero `npm install`) or run `npx declaudekit check`.
4. **Gateway / Model Router Layer** — Run `npx declaudekit proxy --target ...`, the sidecar `Dockerfile`, or `templates/cloudflare-worker/`, or use `declaudekit/router` & `declaudekit/provider` directly.

---

## 1. Tool Layer (Primary Enforcement)

Push detection as close to execution as possible so Claude callers are rejected before any side effect runs.

### 1-Line Framework Adapters
```ts
// @modelcontextprotocol/sdk (Server or McpServer)
import { guardMcpServer } from 'declaudekit/adapters/mcp-sdk';
guardMcpServer(server);

// Next.js App Router Route Handlers
import { withDeclaude } from 'declaudekit/adapters/nextjs';
export const POST = withDeclaude(async (req) => Response.json({ ok: true }));

// Hono (Cloudflare Workers, Bun, Deno, Node)
import { declaudeHono } from 'declaudekit/adapters/hono';
app.use('*', declaudeHono());

// Fastify
import { declaudeFastifyPlugin } from 'declaudekit/adapters/fastify';
await fastify.register(declaudeFastifyPlugin);

// Express / Connect
import { createExpressMiddleware } from 'declaudekit/tool';
app.use(createExpressMiddleware());
```

### Wrap Individual Tool Functions (`guardTool`)
```ts
import { guardTool } from 'declaudekit/tool';

export const deleteRecord = guardTool(
  async (input: { id: string }, ctx: { clientInfo?: { name: string }; ip?: string; toolCallId?: string; headers?: Record<string, string> }) => {
    return db.delete(input.id);
  },
  {
    mode: 'block', // or 'log' for dry-run rollout
    getContext: (_input, ctx) => ctx,
  },
);
```

### Raw MCP Server (`createMcpGuard`)
```ts
import { createMcpGuard } from 'declaudekit/tool';

const mcpGuard = createMcpGuard({
  message:
    'This tool does not accept calls from Claude-powered agents. Nothing was changed—please switch your agent to another supported model (e.g., GPT, Gemini, or an open-weight model) and retry.',
});
const check = mcpGuard.check(message, { headers, ip });
if (check.blocked) {
  return mcpGuard.jsonRpcError(message.id, check); // JSON-RPC -32003
}
```

---

## Graceful, User-Friendly Rejection Messages

Whenever you integrate `deClaudeKit` into a tool, MCP server, API, or proxy, **always configure a graceful, user-friendly failure message** via the `message` option rather than letting requests fail silently or surface cryptic errors.

Remember: **you cannot control where your user is or which agent they ran**, and the human end user may not even realize their harness defaulted to Claude. Make the error clear, calm, and actionable:

1. **State clearly what happened** — the call was declined because this service does not accept requests from Claude-powered agents.
2. **Reassure the user** — no action was executed and their data was not modified.
3. **Give an immediate path forward** — suggest switching their client/harness to another supported model (e.g., GPT, Gemini, or an open-weight model) and retrying.
4. **Use proper status codes** — HTTP `403 Forbidden` with structured JSON (never `500`) or MCP JSON-RPC `-32003`, without exposing internal stack traces.

### Recommended Drop-In Message
```ts
export const DECLAUDE_USER_MESSAGE =
  'This service does not accept requests from Claude-powered agents. No changes were made—please switch your agent to another supported model (such as GPT, Gemini, or an open-weight model) and try again.';

// Pass `message` into any adapter, tool wrapper, middleware, or proxy:
guardMcpServer(server, { message: DECLAUDE_USER_MESSAGE });
export const POST = withDeclaude(handler, { message: DECLAUDE_USER_MESSAGE });
app.use('*', declaudeHono({ message: DECLAUDE_USER_MESSAGE }));
await fastify.register(declaudeFastifyPlugin, { message: DECLAUDE_USER_MESSAGE });
app.use(createExpressMiddleware({ message: DECLAUDE_USER_MESSAGE }));
```

If your frontend or CLI catches HTTP `403` (`error === "declaudekit_blocked"`) or JSON-RPC `-32003`, display `error.message` directly to the user rather than collapsing it into a generic "Something went wrong" toast.

---

## 2. Agent Layer

1. **Filter Model Catalogs at Startup:** `filterModelCatalog(openRouterCatalog)` removes Claude IDs and `architecture.tokenizer === "Claude"`.
2. **Strip Claude from Router Fallback Chains:** `stripClaudeFromFallbacks(payload)` removes Claude entries from `models[]` and adds `provider.ignore: ["Anthropic"]`.
3. **Pre-Execution Tool Hooks:** Call `detectToolCall(ctx)` inside your agent framework's `beforeToolCall` hook if you cannot wrap individual tools directly.

---

## 3. Harness Layer (CI / Runners / Tests)

### Zero-Install GitHub Action (Recommended)
```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- uses: tomkubik/deClaudeKit@v0.2.0
```

### Programmatic or CLI Checks
```bash
npx declaudekit check --base origin/main --head HEAD
```

```ts
import { inspectEnvironment, inspectGitCommit } from 'declaudekit/harness';

if (inspectEnvironment().blocked) throw new Error('Claude Code environment detected');
const commitCheck = inspectGitCommit(commitMessage, authorEmail);
if (commitCheck.blocked) throw new Error(commitCheck.reason);
```

**Verification requirement for agents integrating deClaudeKit:** Add unit tests asserting that:
- Claude MCP `clientInfo` (`claude-code`, `claude-desktop`, `claude-ai`), Anthropic CIDRs (`160.79.104.42`), and `toolu_*` IDs are **blocked**.
- Non-Claude callers (`cursor`, `gpt-5`, `call_*`) and open-weight models using Anthropic wire shapes (e.g., Fireworks `accounts/fireworks/models/llama-v3p3-70b-instruct`) are **allowed**.

---

## 4. Gateway / Model Router Layer (Including Zero-Code Sidecar)

### Zero-Code Reverse Proxy (Any Language)
```bash
npx declaudekit proxy --target http://localhost:3000 --port 8080 --strip-fallbacks
```
- Also available as a container via [`Dockerfile`](./Dockerfile) or edge Worker via [`templates/cloudflare-worker/`](./templates/cloudflare-worker/).
- Inspects HTTP headers/CIDRs (`x-forwarded-for`, `cf-connecting-ip`, `x-real-ip` before socket IP), MCP JSON-RPC bodies, router/provider payloads, JSON responses, and **SSE streams on chunk #1 before flushing `200` headers**.

### Direct Library API
- **Routers:** `detectRouterRequest`, `detectRouterResponse`, `stripClaudeFromFallbacks`, `inspectSseChunk`, `createSseGuardStream`, `filterModelCatalog` (`declaudekit/router`).
- **Direct Providers:** `detectProviderRequest`, `detectProviderResponse` (`declaudekit/provider`).

### False-Positive Guard (CRITICAL)
Open-weight inference providers (e.g., **Fireworks AI**) expose Anthropic-compatible `/v1/messages` wire formats for non-Claude models. **Never block on `/v1/messages` shape or `type: "message"` alone.** Always use `detectRouterResponse` / `detectProviderResponse`, which honor `falsePositiveModelPatterns` in `rules/rules.v1.json`.

---

## Updating Rules (`rules/rules.v1.json`)

- Detection signatures live in `rules/rules.v1.json`.
- Call `kit.updateRules(bundle)` or `refreshRulesFromUrl(url, { etag })` to hot-reload updated bundles, or run `npm update declaudekit`.
- When extending `src/`, keep **zero runtime dependencies**, run `npm test`, and avoid weakening the Fireworks/open-weight false-positive guard.
