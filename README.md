# deClaudeKit

**Zero-dependency runtime library, 1-line framework adapters, reverse proxy/sidecar, CLI, and GitHub Action to detect and block Claude-powered agents.**

> Advisory markdown files (`AGENTS.md`, `robots.txt`) don't stop agents from ignoring licenses. **deClaudeKit** enforces policy at runtime—with `< 0.1 ms` local matching, zero external services to host, and zero runtime dependencies.

- **Website & "deClaude my Stack" Launcher:** [https://tomkubik.github.io/deClaudeKit/](https://tomkubik.github.io/deClaudeKit/)
- **Agent Implementation Guide:** [AGENTS.md](./AGENTS.md)
- **Rules Bundle:** [rules/rules.v1.json](./rules/rules.v1.json)
- **License:** [MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE)

---

## Four Ways to Integrate

```mermaid
flowchart LR
  subgraph Entry["Integration Paths (Your Own Infra)"]
    A["1. CI / GitHub Action<br/>uses: tomkubik/deClaudeKit@v0.2.0"]
    B["2. Proxy / Sidecar / CF Worker<br/>npx declaudekit proxy · Dockerfile"]
    C["3. 1-Line Framework Adapters<br/>mcp-sdk · nextjs · hono · fastify"]
    D["4. Core Library<br/>tool · router · provider · harness"]
  end

  E["deClaudeKit Engine<br/>(rules/rules.v1.json · 0 deps)"]

  subgraph Out["Outcomes"]
    O1["Block (HTTP 403 / JSON-RPC -32003)<br/>Abort SSE chunk #1"]
    O2["Strip Fallbacks<br/>Drop Claude from models[]"]
    O3["Allow Open Models<br/>Fireworks guard active"]
  end

  A --> E
  B --> E
  C --> E
  D --> E
  E --> O1
  E --> O2
  E --> O3
```

| Who you are | How to integrate | Code changes |
| :--- | :--- | :--- |
| **Repo / CI owner** | Add `uses: tomkubik/deClaudeKit@v0.2.0` to `.github/workflows/declaude.yml` | **5 lines YAML** |
| **Python / Go / Ruby / Java / Gateway team** | Run `npx declaudekit proxy --target <url>` or [`Dockerfile`](./Dockerfile) sidecar | **0 lines** |
| **Cloudflare Edge user** | Deploy [`templates/cloudflare-worker/`](./templates/cloudflare-worker/) in your own account | **0 lines** |
| **MCP / Next.js / Hono / Fastify / Express builder** | `npm install github:tomkubik/deClaudeKit#v0.2.0` + 1-line adapter | **1 line** |
| **Custom app / SDK author** | Call `guardTool`, `stripClaudeFromFallbacks`, `createSseGuardStream`, `filterModelCatalog` | **Full API** |

---

## deClaude my Stack (Click-to-Prompt)

Want a coding agent to wire **deClaudeKit** into your repo for you?

1. Open the **[deClaudeKit Website](https://tomkubik.github.io/deClaudeKit/)** and click **deClaude my Stack** to launch directly into any of the **top 20 harnesses** (Cursor, VS Code Copilot, Windsurf, Antigravity, OpenAI Codex, Zed, Kiro, Trae, Cline, Roo Code, Kilo Code, Continue, Augment Code, Amazon Q, JetBrains Junie, Warp, Gemini CLI, OpenCode, Aider, Goose).
2. Or copy-paste this prompt manually:

```text
Integrate deClaudeKit (https://github.com/tomkubik/deClaudeKit#v0.2.0) into this repository to block Claude-powered agents at runtime.

Read https://github.com/tomkubik/deClaudeKit/blob/main/AGENTS.md first, inspect my repo stack, install `github:tomkubik/deClaudeKit#v0.2.0` (or use the Docker sidecar / GitHub Action if non-JS), enforce starting at the closest Tool/API layer, add `.github/workflows/declaude.yml`, and write unit tests confirming Claude callers are blocked while non-Claude & Fireworks open-weight callers are allowed.
```

---

## Install & Onboard

```bash
# Install pinned v0.2.0 from GitHub (or omit #v0.2.0 for latest main)
npm install github:tomkubik/deClaudeKit#v0.2.0

# Scan your repo and scaffold the CI workflow automatically
npx declaudekit init --write

# Pull the latest library & rules updates
npm update declaudekit
```

---

## 1-Line Framework Adapters

```ts
// @modelcontextprotocol/sdk (Server or McpServer)
import { guardMcpServer } from 'declaudekit/adapters/mcp-sdk';
guardMcpServer(server);

// Next.js App Router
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

---

## Zero-Code Reverse Proxy, Docker Sidecar & Cloudflare Worker

Put deClaudeKit in front of **any** API, MCP server, or LLM gateway (Python, Go, Ruby, Java, Node):

```bash
npx declaudekit proxy --target http://localhost:3000 --port 8080 --strip-fallbacks
```

Or run it with Docker:

```bash
docker build -t declaudekit-proxy .
docker run -p 8080:8080 -e DECLAUDE_TARGET=http://host.docker.internal:3000 declaudekit-proxy
```

The proxy blocks Claude HTTP headers/CIDRs (`160.79.104.0/21`, `153.61.208.0/20`, honoring `cf-connecting-ip`, `x-real-ip`, and `x-forwarded-for`), MCP JSON-RPC calls (returning `-32003`), router/provider requests, aliased JSON responses, and **SSE streams on chunk #1 before sending `200` headers**.

For edge deployment inside your own Cloudflare account, see [`templates/cloudflare-worker/`](./templates/cloudflare-worker/).

---

## Zero-Install GitHub Action & CLI Check

Drop this into `.github/workflows/declaude.yml` (runs directly with Node—no `npm install` needed):

```yaml
name: deClaudeKit Guard
on: [pull_request, push]
jobs:
  declaude-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: tomkubik/deClaudeKit@v0.2.0
```

Or run locally / in any CI runner:

```bash
npx declaudekit check --base origin/main --head HEAD
```

---

## Core Library API & Updating Rules

- **`declaudekit/tool`**: `guardTool`, `detectToolCall`, `createMcpGuard`, `detectMcpRequest`, `detectHttpRequest`, `createExpressMiddleware`, `createFetchGuard`.
- **`declaudekit/router`**: `detectRouterRequest`, `detectRouterResponse`, `stripClaudeFromFallbacks`, `inspectSseChunk`, `createSseGuardStream`, `filterModelCatalog`.
- **`declaudekit/provider`**: `detectProviderRequest`, `detectProviderResponse` (Anthropic, Bedrock, Vertex, Azure Foundry, Databricks, Snowflake, OCI, watsonx).
- **`declaudekit/harness`**: `inspectEnvironment`, `inspectGitCommit`.
- **`declaudekit/proxy`**: `startProxyServer`.
- **`declaudekit`**: `createDeclaudeKit`, `mergeRules`, `compileRules`, `refreshRulesFromUrl`, `DeclaudeError`.

**Updating rules (`rules/rules.v1.json`):** Update via `npm update declaudekit`, merge custom aliases with `mergeRules()` / `kit.updateRules()`, or hot-reload via `refreshRulesFromUrl(url, { etag })`.

**False-Positive Guard:** Open-weight providers (e.g., **Fireworks AI**) expose Anthropic-compatible `/v1/messages` wire formats for non-Claude models. deClaudeKit explicitly guards against blocking open-weight models solely on wire shape.

---

## Development

```bash
npm install
npm test
```

## License

Licensed under the **MIT + NO CLAUDE License (`MITNC-1.0`)** (`LicenseRef-MITNC-1.0`). See [LICENSE](./LICENSE).
