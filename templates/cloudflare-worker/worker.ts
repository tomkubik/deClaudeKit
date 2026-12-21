import {
  createSseGuardStream,
  detectHttpRequest,
  detectMcpRequest,
  detectProviderRequest,
  detectProviderResponse,
  detectRouterRequest,
  detectRouterResponse,
  stripClaudeFromFallbacks,
  DeclaudeError,
  type DetectionResult,
  type EnforcementMode,
  type McpJsonRpcMessage,
  type RouterRequestBody,
  type RouterResponseBody,
} from 'declaudekit';

export interface Env {
  TARGET_ORIGIN: string;
  DECLAUDE_MODE?: EnforcementMode;
  DECLAUDE_STRIP_FALLBACKS?: string;
}

function blockedResponse(result: DetectionResult): Response {
  return new Response(
    JSON.stringify({
      error: 'declaudekit_blocked',
      message: result.reason ?? 'Access denied: Claude-powered clients are not permitted.',
      boundary: result.boundary,
      confidence: result.confidence,
      signals: result.signals,
    }),
    {
      status: 403,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    },
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const mode: EnforcementMode = env.DECLAUDE_MODE === 'log' ? 'log' : 'block';
    const stripFallbacks = env.DECLAUDE_STRIP_FALLBACKS === 'true';

    // 1. Edge HTTP check (CIDRs, User-Agent, Anthropic origin headers)
    const httpCheck = detectHttpRequest({
      headers: request.headers,
      url: request.url,
    });
    if (httpCheck.blocked && mode === 'block') {
      return blockedResponse(httpCheck);
    }

    const incomingUrl = new URL(request.url);
    const targetUrl = new URL(incomingUrl.pathname + incomingUrl.search, env.TARGET_ORIGIN);
    const method = request.method.toUpperCase();
    const contentType = (request.headers.get('content-type') ?? '').toLowerCase();

    let bodyToForward: string | ArrayBuffer | null = null;
    if (method !== 'GET' && method !== 'HEAD') {
      if (contentType.includes('application/json')) {
        const text = await request.text();
        bodyToForward = text;
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = undefined;
        }

        if (parsed && typeof parsed === 'object') {
          const obj = parsed as Record<string, unknown>;
          if (obj.jsonrpc === '2.0') {
            const mcpMsg = obj as McpJsonRpcMessage;
            const mcpCheck = detectMcpRequest(mcpMsg, {
              headers: request.headers,
              url: request.url,
            });
            if (mcpCheck.blocked && mode === 'block') {
              return new Response(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: mcpMsg.id ?? null,
                  error: {
                    code: -32003,
                    message: mcpCheck.reason,
                    data: {
                      boundary: mcpCheck.boundary,
                      confidence: mcpCheck.confidence,
                      signals: mcpCheck.signals,
                    },
                  },
                }),
                {
                  status: 403,
                  headers: { 'content-type': 'application/json; charset=utf-8' },
                },
              );
            }
          } else {
            let routerBody = obj as RouterRequestBody;
            if (stripFallbacks && !detectRouterRequest({ model: routerBody.model }).blocked) {
              if (detectRouterRequest(routerBody).blocked) {
                routerBody = stripClaudeFromFallbacks(routerBody);
                bodyToForward = JSON.stringify(routerBody);
              }
            }

            const routerCheck = detectRouterRequest(routerBody, request.headers);
            if (routerCheck.blocked && mode === 'block') {
              return blockedResponse(routerCheck);
            }

            const providerCheck = detectProviderRequest({
              url: targetUrl.toString(),
              headers: request.headers,
              body: routerBody as { model?: string; modelId?: string; anthropic_version?: string },
            });
            if (providerCheck.blocked && mode === 'block') {
              return blockedResponse(providerCheck);
            }
          }
        }
      } else {
        bodyToForward = await request.arrayBuffer();
      }
    }

    const forwardHeaders = new Headers(request.headers);
    forwardHeaders.delete('host');
    forwardHeaders.delete('content-length');

    const upstream = await fetch(targetUrl.toString(), {
      method,
      headers: forwardHeaders,
      body: bodyToForward,
    });

    const respCt = (upstream.headers.get('content-type') ?? '').toLowerCase();

    if (respCt.includes('text/event-stream') && upstream.body) {
      const guarded = upstream.body.pipeThrough(createSseGuardStream({ mode }));
      const reader = guarded.getReader();
      try {
        const first = await reader.read();
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            if (!first.done && first.value) controller.enqueue(first.value);
            try {
              while (!first.done) {
                const next = await reader.read();
                if (next.done) break;
                controller.enqueue(next.value);
              }
              controller.close();
            } catch (err) {
              controller.error(err);
            }
          },
        });
        return new Response(stream, {
          status: upstream.status,
          headers: upstream.headers,
        });
      } catch (err) {
        if (err instanceof DeclaudeError) {
          return blockedResponse(err.result);
        }
        throw err;
      }
    }

    if (respCt.includes('application/json')) {
      const text = await upstream.text();
      try {
        const parsed = JSON.parse(text) as RouterResponseBody;
        const rCheck = detectRouterResponse(parsed, upstream.headers);
        if (rCheck.blocked && mode === 'block') return blockedResponse(rCheck);

        const pCheck = detectProviderResponse({
          url: targetUrl.toString(),
          headers: upstream.headers,
          body: parsed as { id?: string; type?: string; model?: string; stop_reason?: string; content?: Array<{ id?: string; type?: string }> },
        });
        if (pCheck.blocked && mode === 'block') return blockedResponse(pCheck);
      } catch {
        // Non-JSON body; pass through
      }
      return new Response(text, {
        status: upstream.status,
        headers: upstream.headers,
      });
    }

    return upstream;
  },
};
