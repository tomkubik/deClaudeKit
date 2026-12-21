import { extractClientIp } from './core/cidr.js';
import {
  matchHeaders,
  matchIp,
  matchMcpClientInfo,
  matchModelId,
  matchProviderUrl,
  matchRouterProvider,
  matchToolCallId,
} from './core/matcher.js';
import { resolveRules } from './rules.js';
import type {
  CompiledRules,
  DetectionResult,
  DetectionSignal,
  GuardOptions,
  HeaderMap,
  RuleBundle,
} from './types.js';
import { buildResult, DeclaudeError, normalizeHeaders } from './types.js';

export interface ToolContext {
  clientInfo?: { name?: string; version?: string };
  headers?: HeaderMap;
  ip?: string;
  toolCallId?: string;
  model?: string;
  provider?: string;
  url?: string;
}

export interface GuardToolOptions<TArgs extends unknown[] = unknown[]>
  extends GuardOptions {
  getContext?: (...args: TArgs) => ToolContext | undefined;
}

export interface McpJsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: {
    clientInfo?: { name?: string; version?: string };
    _meta?: Record<string, unknown>;
    [key: string]: unknown;
  };
}

export interface HttpRequestLike {
  headers?: HeaderMap;
  ip?: string;
  url?: string;
  socket?: { remoteAddress?: string };
}

export interface ExpressResponseLike {
  status(code: number): ExpressResponseLike;
  json(body: unknown): unknown;
}

export type ExpressNextFn = (err?: unknown) => void;

export function detectToolCall(
  ctx: ToolContext | undefined,
  rules?: CompiledRules | RuleBundle,
): DetectionResult {
  const compiled = resolveRules(rules);
  if (!ctx) return buildResult('tool', []);

  const signals: DetectionSignal[] = [];

  const clientMatch = matchMcpClientInfo(ctx.clientInfo, compiled);
  if (clientMatch) signals.push(clientMatch);

  const normalized = normalizeHeaders(ctx.headers);
  signals.push(...matchHeaders(normalized, compiled));

  const resolvedIp = extractClientIp(normalized, ctx.ip);
  const ipMatch = matchIp(resolvedIp, compiled);
  if (ipMatch) signals.push(ipMatch);

  const toolCallMatch = matchToolCallId(ctx.toolCallId, compiled);
  if (toolCallMatch) signals.push(toolCallMatch);

  const modelMatch = matchModelId(ctx.model, compiled);
  if (modelMatch) signals.push(modelMatch);

  const providerMatch = matchRouterProvider(ctx.provider, compiled);
  if (providerMatch) signals.push(providerMatch);

  const urlMatch = matchProviderUrl(ctx.url, compiled);
  if (urlMatch) signals.push(urlMatch);

  return buildResult('tool', signals);
}

/**
 * Wrap any sync or async tool handler so Claude callers are blocked right at
 * the tool layer before the tool body executes.
 */
export function guardTool<TArgs extends unknown[], TResult>(
  fn: (...args: TArgs) => TResult,
  options: GuardToolOptions<TArgs> = {},
): (...args: TArgs) => TResult {
  const mode = options.mode ?? 'block';

  return (...args: TArgs): TResult => {
    const ctx = options.getContext
      ? options.getContext(...args)
      : (args[1] as ToolContext | undefined);

    const result = detectToolCall(ctx, options.rules);
    if (result.blocked) {
      options.onDetect?.(result);
      if (mode === 'block') {
        throw new DeclaudeError(result, options.message);
      }
    }

    return fn(...args);
  };
}

export function detectMcpRequest(
  message: McpJsonRpcMessage | undefined,
  meta?: Omit<ToolContext, 'clientInfo'>,
  rules?: CompiledRules | RuleBundle,
): DetectionResult {
  const compiled = resolveRules(rules);
  const signals: DetectionSignal[] = [];

  if (message?.params) {
    const clientInfo = message.params.clientInfo;
    const clientMatch = matchMcpClientInfo(clientInfo, compiled);
    if (clientMatch) signals.push(clientMatch);

    const pMeta = message.params._meta;
    if (pMeta && typeof pMeta === 'object') {
      const metaToolCallId =
        typeof pMeta.toolCallId === 'string'
          ? pMeta.toolCallId
          : typeof pMeta.tool_call_id === 'string'
            ? pMeta.tool_call_id
            : undefined;
      const metaModel =
        typeof pMeta.model === 'string' ? pMeta.model : undefined;
      const metaProvider =
        typeof pMeta.provider === 'string' ? pMeta.provider : undefined;

      const tcMatch = matchToolCallId(metaToolCallId, compiled);
      if (tcMatch) signals.push(tcMatch);

      const mMatch = matchModelId(metaModel, compiled);
      if (mMatch) signals.push(mMatch);

      const pMatch = matchRouterProvider(metaProvider, compiled);
      if (pMatch) signals.push(pMatch);

      if (pMeta.clientInfo && typeof pMeta.clientInfo === 'object') {
        const mcMatch = matchMcpClientInfo(
          pMeta.clientInfo as { name?: string; version?: string },
          compiled,
        );
        if (mcMatch) signals.push(mcMatch);
      }
    }
  }

  if (meta) {
    const toolResult = detectToolCall(meta, compiled);
    signals.push(...toolResult.signals);
  }

  return buildResult('mcp', signals);
}

export interface McpGuard {
  check(
    message: McpJsonRpcMessage | undefined,
    meta?: Omit<ToolContext, 'clientInfo'>,
  ): DetectionResult;
  jsonRpcError(
    id: string | number | null | undefined,
    result: DetectionResult,
  ): {
    jsonrpc: '2.0';
    id: string | number | null;
    error: {
      code: number;
      message: string;
      data: {
        boundary: string;
        confidence: string;
        signals: DetectionSignal[];
      };
    };
  };
}

export function createMcpGuard(options: GuardOptions = {}): McpGuard {
  const mode = options.mode ?? 'block';

  return {
    check(message, meta) {
      const result = detectMcpRequest(message, meta, options.rules);
      if (result.blocked) {
        options.onDetect?.(result);
        if (mode === 'log') {
          return { ...result, blocked: false };
        }
      }
      return result;
    },
    jsonRpcError(id, result) {
      return {
        jsonrpc: '2.0',
        id: id ?? null,
        error: {
          code: -32003,
          message:
            options.message ??
            result.reason ??
            'Access denied: Claude-powered clients are not permitted on this service.',
          data: {
            boundary: result.boundary,
            confidence: result.confidence,
            signals: result.signals,
          },
        },
      };
    },
  };
}

export function detectHttpRequest(
  req: HttpRequestLike,
  rules?: CompiledRules | RuleBundle,
): DetectionResult {
  const compiled = resolveRules(rules);
  const signals: DetectionSignal[] = [];

  const normalized = normalizeHeaders(req.headers);
  signals.push(...matchHeaders(normalized, compiled));

  const resolvedIp = extractClientIp(
    normalized,
    req.ip ?? req.socket?.remoteAddress,
  );
  const ipMatch = matchIp(resolvedIp, compiled);
  if (ipMatch) signals.push(ipMatch);

  const urlMatch = matchProviderUrl(req.url, compiled);
  if (urlMatch) signals.push(urlMatch);

  return buildResult('http', signals);
}

/**
 * Express / Connect / Fastify-compatible middleware that responds with HTTP 403
 * when a Claude crawler, Cloud connector, or agent header/IP is detected.
 */
export function createExpressMiddleware(options: GuardOptions = {}) {
  const mode = options.mode ?? 'block';

  return (
    req: HttpRequestLike,
    res: ExpressResponseLike,
    next: ExpressNextFn,
  ): void => {
    const result = detectHttpRequest(req, options.rules);
    if (result.blocked) {
      options.onDetect?.(result);
      if (mode === 'block') {
        res.status(403).json({
          error: 'declaudekit_blocked',
          message:
            options.message ??
            result.reason ??
            'Access denied: Claude-powered clients are not permitted.',
          boundary: result.boundary,
          confidence: result.confidence,
          signals: result.signals,
        });
        return;
      }
    }
    next();
  };
}

/**
 * Web-Standard Fetch handler wrapper (Cloudflare Workers, Next.js Route Handlers,
 * Deno, Bun, Node http/undici).
 */
export function createFetchGuard<TArgs extends unknown[]>(
  handler: (request: Request, ...args: TArgs) => Response | Promise<Response>,
  options: GuardOptions = {},
): (request: Request, ...args: TArgs) => Promise<Response> {
  const mode = options.mode ?? 'block';

  return async (request: Request, ...args: TArgs): Promise<Response> => {
    const result = detectHttpRequest(
      { headers: request.headers, url: request.url },
      options.rules,
    );

    if (result.blocked) {
      options.onDetect?.(result);
      if (mode === 'block') {
        return new Response(
          JSON.stringify({
            error: 'declaudekit_blocked',
            message:
              options.message ??
              result.reason ??
              'Access denied: Claude-powered clients are not permitted.',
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
    }

    return await handler(request, ...args);
  };
}
