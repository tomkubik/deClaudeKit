# deClaudeKit Cloudflare Worker Edge Guard

Deploy a zero-code edge proxy in front of any public API, remote MCP server, or LLM gateway inside **your own** Cloudflare account (free tier supports 100k requests/day, \$0 egress).

## Deploy in 3 Steps

1. Initialize and install `declaudekit` from GitHub:
   ```bash
   npm init -y
   npm install github:tomkubik/deClaudeKit#v0.2.0
   ```
2. Set `TARGET_ORIGIN` in `wrangler.toml` to your API, MCP server, or gateway origin URL.
3. Deploy:
   ```bash
   npx wrangler deploy
   ```

> Set `DECLAUDE_MODE = "log"` for dry-run rollouts, or `DECLAUDE_STRIP_FALLBACKS = "true"` to automatically strip Claude models from OpenRouter `models[]` fallback arrays.
