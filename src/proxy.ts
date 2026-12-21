import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { extractClientIp } from './core/cidr.js';
import { detectProviderRequest, detectProviderResponse } from './provider.js';
import {
  createSseGuardStream,
  detectRouterRequest,
  detectRouterResponse,
  stripClaudeFromFallbacks,
  type RouterRequestBody,
  type RouterResponseBody,
} from './router.js';
import { resolveRules } from './rules.js';
import { detectHttpRequest, detectMcpRequest, type McpJsonRpcMessage } from './tool.js';
import {
  DeclaudeError,
  type CompiledRules,
  type DetectionResult,
  type EnforcementMode,
  type RuleBundle,
} from './types.js';

export interface ProxyOptions {
  target: string;
  port?: number;
  host?: string;
  mode?: EnforcementMode;
  stripFallbacks?: boolean;
  rules?: CompiledRules | RuleBundle;
  onDetect?: (result: DetectionResult) => void;
  message?: string;
}

export interface ProxyServerHandle {
  server: http.Server;
  port: number;
  host: string;
  url: string;
  close(): Promise<void>;
}

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
]);

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function blockedPayload(result: DetectionResult, message?: string) {
  return {
    error: 'declaudekit_blocked',
    message:
      message ??
      result.reason ??
      'Access denied: Claude-powered clients are not permitted.',
    boundary: result.boundary,
    confidence: result.confidence,
    signals: result.signals,
  };
}

function jsonRpcBlockedPayload(
  id: string | number | null | undefined,
  result: DetectionResult,
  message?: string,
) {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: {
      code: -32003,
      message:
        message ??
        result.reason ??
        'Access denied: Claude-powered clients are not permitted.',
      data: {
        boundary: result.boundary,
        confidence: result.confidence,
        signals: result.signals,
      },
    },
  };
}

function buildForwardHeaders(req: IncomingMessage): Headers {
  const out = new Headers();
  for (const [key, val] of Object.entries(req.headers)) {
    if (val === undefined) continue;
    if (HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
    out.set(key, Array.isArray(val) ? val.join(', ') : val);
  }
  return out;
}

function copyResponseHeaders(from: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  from.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'content-encoding') return;
    out[key] = value;
  });
  return out;
}

/**
 * Start a zero-dependency reverse proxy / sidecar in front of any API, MCP server,
 * or LLM gateway. Inspects HTTP headers/CIDRs, MCP JSON-RPC bodies, router/provider
 * JSON bodies, and aborts SSE streams on chunk #1 before leaking tokens.
 */
export async function startProxyServer(
  options: ProxyOptions,
): Promise<ProxyServerHandle> {
  const mode: EnforcementMode = options.mode ?? 'block';
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 8080;
  const compiled = resolveRules(options.rules);
  const targetOrigin = new URL(options.target);

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = req.url ?? '/';
      const clientIp =
        extractClientIp(req.headers) ?? req.socket?.remoteAddress;

      // 1. Incoming HTTP edge check (CIDRs, User-Agent, Anthropic origin headers, URL)
      const httpCheck = detectHttpRequest(
        { headers: req.headers, ip: clientIp, url: reqUrl },
        compiled,
      );
      if (httpCheck.blocked) {
        options.onDetect?.(httpCheck);
        if (mode === 'block') {
          sendJson(res, 403, blockedPayload(httpCheck, options.message));
          return;
        }
      }

      // 2. Buffer JSON request bodies on mutating methods to inspect MCP / Router / Provider payloads
      const method = (req.method ?? 'GET').toUpperCase();
      const hasBody = method !== 'GET' && method !== 'HEAD';
      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();

      let forwardBody: Buffer | undefined;
      if (hasBody) {
        forwardBody = await readBody(req);

        if (contentType.includes('application/json') && forwardBody.length > 0) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(forwardBody.toString('utf8'));
          } catch {
            parsed = undefined;
          }

          if (parsed && typeof parsed === 'object') {
            const obj = parsed as Record<string, unknown>;

            if (obj.jsonrpc === '2.0') {
              const mcpMsg = obj as McpJsonRpcMessage;
              const mcpCheck = detectMcpRequest(
                mcpMsg,
                { headers: req.headers, ip: clientIp, url: reqUrl },
                compiled,
              );
              if (mcpCheck.blocked) {
                options.onDetect?.(mcpCheck);
                if (mode === 'block') {
                  sendJson(
                    res,
                    403,
                    jsonRpcBlockedPayload(mcpMsg.id, mcpCheck, options.message),
                  );
                  return;
                }
              }
            } else {
              let routerBody = obj as RouterRequestBody;

              if (options.stripFallbacks) {
                const primaryCheck = detectRouterRequest(
                  { model: routerBody.model },
                  undefined,
                  compiled,
                );
                if (!primaryCheck.blocked) {
                  const fullCheck = detectRouterRequest(routerBody, undefined, compiled);
                  if (fullCheck.blocked) {
                    routerBody = stripClaudeFromFallbacks(routerBody, compiled);
                    forwardBody = Buffer.from(JSON.stringify(routerBody), 'utf8');
                  }
                }
              }

              const routerCheck = detectRouterRequest(
                routerBody,
                req.headers,
                compiled,
              );
              if (routerCheck.blocked) {
                options.onDetect?.(routerCheck);
                if (mode === 'block') {
                  sendJson(res, 403, blockedPayload(routerCheck, options.message));
                  return;
                }
              }

              const providerCheck = detectProviderRequest(
                {
                  url: new URL(reqUrl, targetOrigin).toString(),
                  headers: req.headers,
                  body: routerBody as {
                    model?: string;
                    modelId?: string;
                    anthropic_version?: string;
                  },
                },
                compiled,
              );
              if (providerCheck.blocked) {
                options.onDetect?.(providerCheck);
                if (mode === 'block') {
                  sendJson(res, 403, blockedPayload(providerCheck, options.message));
                  return;
                }
              }
            }
          }
        }
      }

      // 3. Forward request upstream
      const upstreamUrl = new URL(reqUrl, targetOrigin);
      const forwardHeaders = buildForwardHeaders(req);
      if (forwardBody) {
        forwardHeaders.set('content-length', String(forwardBody.length));
      }

      const upstream = await fetch(upstreamUrl, {
        method,
        headers: forwardHeaders,
        body: forwardBody ? new Uint8Array(forwardBody) : undefined,
      });

      const upstreamCt = (upstream.headers.get('content-type') ?? '').toLowerCase();

      // 4. Inspect SSE streams on chunk #1 BEFORE flushing 200 headers
      if (upstreamCt.includes('text/event-stream') && upstream.body) {
        const guarded = upstream.body.pipeThrough(
          createSseGuardStream({
            rules: compiled,
            mode,
            onDetect: options.onDetect,
            message: options.message,
          }),
        );
        const reader = guarded.getReader();

        let firstRead: ReadableStreamReadResult<Uint8Array>;
        try {
          firstRead = await reader.read();
        } catch (err) {
          if (err instanceof DeclaudeError) {
            sendJson(res, 403, blockedPayload(err.result, options.message));
            return;
          }
          throw err;
        }

        const respHeaders = copyResponseHeaders(upstream.headers);
        res.writeHead(upstream.status, respHeaders);

        if (!firstRead.done && firstRead.value) {
          res.write(firstRead.value);
        }

        try {
          while (!firstRead.done) {
            const next = await reader.read();
            if (next.done) break;
            res.write(next.value);
          }
        } catch {
          // Stream aborted mid-flight by guard
        } finally {
          res.end();
        }
        return;
      }

      // 5. Inspect JSON upstream responses (resolves aliases; preserves Fireworks guard)
      if (upstreamCt.includes('application/json')) {
        const rawBuf = Buffer.from(await upstream.arrayBuffer());
        let parsedResp: unknown;
        try {
          parsedResp = JSON.parse(rawBuf.toString('utf8'));
        } catch {
          parsedResp = undefined;
        }

        if (parsedResp && typeof parsedResp === 'object') {
          const routerRespCheck = detectRouterResponse(
            parsedResp as RouterResponseBody,
            upstream.headers,
            compiled,
          );
          if (routerRespCheck.blocked) {
            options.onDetect?.(routerRespCheck);
            if (mode === 'block') {
              sendJson(res, 403, blockedPayload(routerRespCheck, options.message));
              return;
            }
          }

          const providerRespCheck = detectProviderResponse(
            {
              url: upstreamUrl.toString(),
              headers: upstream.headers,
              body: parsedResp as {
                id?: string;
                type?: string;
                model?: string;
                stop_reason?: string;
                content?: Array<{ id?: string; type?: string }>;
              },
            },
            compiled,
          );
          if (providerRespCheck.blocked) {
            options.onDetect?.(providerRespCheck);
            if (mode === 'block') {
              sendJson(res, 403, blockedPayload(providerRespCheck, options.message));
              return;
            }
          }
        }

        const respHeaders = copyResponseHeaders(upstream.headers);
        respHeaders['content-length'] = String(rawBuf.length);
        res.writeHead(upstream.status, respHeaders);
        res.end(rawBuf);
        return;
      }

      // 6. Pass through non-JSON / non-SSE responses
      const passBuf = Buffer.from(await upstream.arrayBuffer());
      const respHeaders = copyResponseHeaders(upstream.headers);
      respHeaders['content-length'] = String(passBuf.length);
      res.writeHead(upstream.status, respHeaders);
      res.end(passBuf);
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 502, {
          error: 'declaudekit_proxy_error',
          message: err instanceof Error ? err.message : String(err),
        });
      } else {
        res.end();
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort =
    addr && typeof addr === 'object' ? addr.port : port;
  const url = `http://${host}:${actualPort}`;

  return {
    server,
    port: actualPort,
    host,
    url,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
