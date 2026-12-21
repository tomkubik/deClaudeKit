import { detectMcpRequest, type McpJsonRpcMessage } from '../tool.js';
import { DeclaudeError, type GuardOptions, type HeaderMap } from '../types.js';

export interface McpSdkExtraLike {
  requestInfo?: {
    headers?: HeaderMap;
    ip?: string;
    url?: string;
    [key: string]: unknown;
  };
  authInfo?: {
    clientId?: string;
    [key: string]: unknown;
  };
  _meta?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface McpServerLike {
  setRequestHandler?: (schema: any, handler: (...args: any[]) => any) => unknown;
  tool?: (...args: any[]) => unknown;
  registerTool?: (...args: any[]) => unknown;
  [key: string]: unknown;
}

function extractMcpMessage(
  requestOrArgs: unknown,
  extra?: McpSdkExtraLike,
): McpJsonRpcMessage {
  if (requestOrArgs && typeof requestOrArgs === 'object') {
    const obj = requestOrArgs as Record<string, unknown>;
    if ('params' in obj && obj.params && typeof obj.params === 'object') {
      return {
        jsonrpc: '2.0',
        method: typeof obj.method === 'string' ? obj.method : undefined,
        params: obj.params as McpJsonRpcMessage['params'],
      };
    }
    if ('_meta' in obj || 'clientInfo' in obj) {
      return {
        jsonrpc: '2.0',
        params: obj as McpJsonRpcMessage['params'],
      };
    }
  }

  return {
    jsonrpc: '2.0',
    params: extra?._meta ? { _meta: extra._meta } : undefined,
  };
}

/**
 * Wrap a single `@modelcontextprotocol/sdk` request or tool handler so Claude
 * callers are rejected with a DeclaudeError (`jsonRpcCode: -32003`).
 */
export function wrapMcpHandler<TArgs extends unknown[], TResult>(
  handler: (...args: TArgs) => TResult,
  options: GuardOptions = {},
): (...args: TArgs) => TResult {
  const mode = options.mode ?? 'block';

  return (...args: TArgs): TResult => {
    const maybeFirst = args[0];
    const maybeExtra = (
      args.length >= 2 ? args[1] : undefined
    ) as McpSdkExtraLike | undefined;

    const message = extractMcpMessage(maybeFirst, maybeExtra);
    const headers = maybeExtra?.requestInfo?.headers;
    const ip =
      typeof maybeExtra?.requestInfo?.ip === 'string'
        ? maybeExtra.requestInfo.ip
        : undefined;
    const url =
      typeof maybeExtra?.requestInfo?.url === 'string'
        ? maybeExtra.requestInfo.url
        : undefined;

    const result = detectMcpRequest(message, { headers, ip, url }, options.rules);
    if (result.blocked) {
      options.onDetect?.(result);
      if (mode === 'block') {
        throw new DeclaudeError(result, options.message);
      }
    }

    return handler(...args);
  };
}

/**
 * 1-line guard for `@modelcontextprotocol/sdk` `Server` and `McpServer` instances.
 * Wraps `setRequestHandler`, `tool`, and `registerTool` in place so all
 * registered handlers automatically reject Claude callers before execution.
 */
export function guardMcpServer<T extends McpServerLike>(
  server: T,
  options: GuardOptions = {},
): T {
  if (typeof server.setRequestHandler === 'function') {
    const origSetHandler = server.setRequestHandler.bind(server);
    server.setRequestHandler = (schema: unknown, handler: (...args: any[]) => any) => {
      return origSetHandler(schema, wrapMcpHandler(handler, options));
    };
  }

  if (typeof server.tool === 'function') {
    const origTool = server.tool.bind(server);
    server.tool = (...args: any[]) => {
      const lastIdx = args.length - 1;
      if (lastIdx >= 0 && typeof args[lastIdx] === 'function') {
        args[lastIdx] = wrapMcpHandler(args[lastIdx], options);
      }
      return origTool(...args);
    };
  }

  if (typeof server.registerTool === 'function') {
    const origRegisterTool = server.registerTool.bind(server);
    server.registerTool = (...args: any[]) => {
      const lastIdx = args.length - 1;
      if (lastIdx >= 0 && typeof args[lastIdx] === 'function') {
        args[lastIdx] = wrapMcpHandler(args[lastIdx], options);
      }
      return origRegisterTool(...args);
    };
  }

  return server;
}
