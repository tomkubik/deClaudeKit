# deClaudeKit

**Zero-dependency runtime library to detect and block Claude-powered agents across tool, MCP, HTTP edge, model router, direct provider, and harness layers.**

> Advisory markdown files (`AGENTS.md`, `robots.txt`) don't stop agents from ignoring licenses. **deClaudeKit** enforces policy in code—with `< 0.1 ms` local matching, zero network calls per request, and zero runtime dependencies.

- **Website:** [https://tomkubik.github.io/deClaudeKit/](https://tomkubik.github.io/deClaudeKit/)
- **Agent Implementation Guide:** [AGENTS.md](./AGENTS.md)
- **Rules Bundle:** [rules/rules.v1.json](./rules/rules.v1.json)
- **License:** [MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE)

---

## Install from GitHub

```bash
# Latest from main
npm install github:tomkubik/deClaudeKit

# Pinned release tag
npm install github:tomkubik/deClaudeKit#v0.1.0

# Pull the latest rules & library updates
npm update declaudekit
```

---

## Quick Start

### 1. Tool & MCP Layer (Recommended Primary Boundary)

```ts
import { guardTool, createMcpGuard } from 'declaudekit/tool';

// Wrap any sync/async tool function
export const runQuery = guardTool(async (input: { sql: string }, ctx) => {
  return db.query(input.sql);
});

// Guard an MCP server (checks clientInfo, _meta, toolu_* IDs, headers, IP CIDRs)
const mcpGuard = createMcpGuard();
const result = mcpGuard.check(jsonRpcMessage, { headers, ip });
if (result.blocked) {
  return mcpGuard.jsonRpcError(jsonRpcMessage.id, result); // JSON-RPC -32003
}
```

### 2. HTTP / Edge Middleware

```ts
import { createFetchGuard, createExpressMiddleware } from 'declaudekit/tool';

// Cloudflare Workers / Next.js / Deno / Bun
export const GET = createFetchGuard(async (req) => new Response('ok'));

// Express / Connect / Fastify
app.use(createExpressMiddleware()); // Returns HTTP 403 JSON on match
```

### 3. Model Router Layer (OpenRouter, Nous Portal, Portkey, Requesty, LiteLLM)

```ts
import {
  detectRouterRequest,
  detectRouterResponse,
  stripClaudeFromFallbacks,
  createSseGuardStream,
  filterModelCatalog,
} from 'declaudekit/router';

// Pre-flight block (including OpenRouter models[] fallback arrays)
const reqCheck = detectRouterRequest(payload, headers);

// Or strip Claude models from fallback arrays and add provider.ignore: ["Anthropic"]
const safePayload = stripClaudeFromFallbacks(payload);

// Abort streaming SSE on chunk #1 (Responses API & Anthropic Messages)
const guardedStream = upstreamResponse.body!.pipeThrough(createSseGuardStream());

// Filter /api/v1/models catalogs (checks IDs + architecture.tokenizer === "Claude")
const allowedCatalog = filterModelCatalog(openRouterModels);
```

### 4. Direct Provider Layer

```ts
import { detectProviderRequest, detectProviderResponse } from 'declaudekit/provider';

// Covers Anthropic Direct, AWS Bedrock, Google Vertex AI, Azure AI Foundry,
// Databricks Mosaic AI, Snowflake Cortex, Oracle OCI, and IBM watsonx
const check = detectProviderResponse({ url, headers, body });
```

### 5. Harness & CI Layer

```ts
import { inspectEnvironment, inspectGitCommit } from 'declaudekit/harness';

const envCheck = inspectEnvironment(); // Checks CLAUDECODE, CLAUDE_CODE_ENTRYPOINT, ...
const gitCheck = inspectGitCommit(commitMessage, authorEmail);
```

### Unified Facade

```ts
import { createDeclaudeKit } from 'declaudekit';

const kit = createDeclaudeKit({ mode: 'block' }); // or 'log' for dry-run
kit.tool.detect({ ip: '160.79.104.42' }); // { blocked: true, ... }
```

---

## Coverage Summary

| Layer | Subpath Export | Key Signals |
| :--- | :--- | :--- |
| **Tool** | `declaudekit/tool` | `clientInfo`, `toolu_*` IDs, headers, Anthropic CIDRs, `model`/`provider` |
| **MCP** | `declaudekit/tool` | `initialize` `params.clientInfo`, `tools/call` `params._meta`, `-32003` JSON-RPC error |
| **HTTP Edge** | `declaudekit/tool` | `160.79.104.0/21`, `153.61.208.0/20`, `ClaudeBot`, `Claude-User`, `claude-code/` |
| **Model Router** | `declaudekit/router` | OpenAI Chat/Responses & Anthropic Messages schemas, `models[]`, `toolu_bdrk_*`/`toolu_vrtx_*`, SSE chunk-1 abort, `architecture.tokenizer` |
| **Direct Provider** | `declaudekit/provider` | Exact IDs + regexes across Anthropic, Bedrock, Vertex, Azure Foundry, Databricks, Snowflake, OCI, watsonx |
| **Harness / CI** | `declaudekit/harness` | `Co-Authored-By: Claude`, `@anthropic.com` author email, `CLAUDECODE` env markers |

**False-Positive Guard:** Open-weight providers (e.g., **Fireworks AI**) expose Anthropic-compatible `/v1/messages` wire formats for non-Claude models. deClaudeKit explicitly guards against blocking open-weight models solely on wire shape.

---

## Updating Detection Rules

All detection signatures live in [`rules/rules.v1.json`](./rules/rules.v1.json). You can:
1. Update the package directly from GitHub (`npm update declaudekit`).
2. Load or merge custom rules at runtime with `mergeRules()` / `kit.updateRules()`.
3. Poll a future harvester-published `rules.v1.json` using the built-in ETag-aware `refreshRulesFromUrl(url, { etag })` helper.

---

## Development

```bash
npm install
npm test
```

## License

Licensed under the **MIT + NO CLAUDE License (`MITNC-1.0`)** (`LicenseRef-MITNC-1.0`). See [LICENSE](./LICENSE).
