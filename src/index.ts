import {
  DEFAULT_RULES,
  DEFAULT_RULES_BUNDLE,
  compileRules,
  mergeRules,
  refreshRulesFromUrl,
  resolveRules,
} from './rules.js';
import {
  createExpressMiddleware,
  createFetchGuard,
  createMcpGuard,
  detectHttpRequest,
  detectMcpRequest,
  detectToolCall,
  guardTool,
  type ExpressNextFn,
  type ExpressResponseLike,
  type GuardToolOptions,
  type HttpRequestLike,
  type McpGuard,
  type McpJsonRpcMessage,
  type ToolContext,
} from './tool.js';
import {
  createSseGuardStream,
  detectRouterRequest,
  detectRouterResponse,
  filterModelCatalog,
  inspectSseChunk,
  stripClaudeFromFallbacks,
  type CatalogModelEntry,
  type ModelCatalogObject,
  type RouterRequestBody,
  type RouterResponseBody,
} from './router.js';
import {
  detectProviderRequest,
  detectProviderResponse,
  type ProviderRequestInput,
  type ProviderResponseInput,
} from './provider.js';
import { inspectEnvironment, inspectGitCommit } from './harness.js';
import {
  startProxyServer,
  type ProxyOptions,
  type ProxyServerHandle,
} from './proxy.js';
import {
  DeclaudeError,
  type Boundary,
  type CompiledRules,
  type Confidence,
  type DetectionResult,
  type DetectionSignal,
  type EnforcementMode,
  type GuardOptions,
  type HeaderMap,
  type RuleBundle,
} from './types.js';

export interface DeclaudeKitOptions {
  rules?: CompiledRules | RuleBundle;
  mode?: EnforcementMode;
  onDetect?: (result: DetectionResult) => void;
  message?: string;
}

/**
 * Unified facade binding a shared ruleset and enforcement mode across
 * tool, MCP, HTTP edge, model router, direct provider, and harness layers.
 */
export function createDeclaudeKit(options: DeclaudeKitOptions = {}) {
  let activeRules: CompiledRules = resolveRules(options.rules);
  const mode: EnforcementMode = options.mode ?? 'block';
  const baseOptions = (): GuardOptions => ({
    rules: activeRules,
    mode,
    onDetect: options.onDetect,
    message: options.message,
  });

  return {
    get rules(): CompiledRules {
      return activeRules;
    },
    updateRules(next: CompiledRules | RuleBundle): void {
      activeRules = resolveRules(next);
    },
    tool: {
      detect: (ctx: ToolContext | undefined) => detectToolCall(ctx, activeRules),
      guard: <TArgs extends unknown[], TResult>(
        fn: (...args: TArgs) => TResult,
        opts?: Omit<GuardToolOptions<TArgs>, 'rules'>,
      ) => guardTool(fn, { ...baseOptions(), ...opts }),
    },
    mcp: {
      detect: (
        message: McpJsonRpcMessage | undefined,
        meta?: Omit<ToolContext, 'clientInfo'>,
      ) => detectMcpRequest(message, meta, activeRules),
      createGuard: (opts?: Omit<GuardOptions, 'rules'>) =>
        createMcpGuard({ ...baseOptions(), ...opts }),
    },
    http: {
      detect: (req: HttpRequestLike) => detectHttpRequest(req, activeRules),
      expressMiddleware: (opts?: Omit<GuardOptions, 'rules'>) =>
        createExpressMiddleware({ ...baseOptions(), ...opts }),
      fetchGuard: <TArgs extends unknown[]>(
        handler: (request: Request, ...args: TArgs) => Response | Promise<Response>,
        opts?: Omit<GuardOptions, 'rules'>,
      ) => createFetchGuard(handler, { ...baseOptions(), ...opts }),
    },
    router: {
      detectRequest: (body: RouterRequestBody | undefined, headers?: HeaderMap) =>
        detectRouterRequest(body, headers, activeRules),
      detectResponse: (body: RouterResponseBody | undefined, headers?: HeaderMap) =>
        detectRouterResponse(body, headers, activeRules),
      stripFallbacks: <T extends RouterRequestBody>(body: T) =>
        stripClaudeFromFallbacks(body, activeRules),
      inspectSseChunk: (line: string) => inspectSseChunk(line, activeRules),
      createSseGuardStream: (opts?: Omit<GuardOptions, 'rules'>) =>
        createSseGuardStream({ ...baseOptions(), ...opts }),
      filterCatalog: <
        T extends string[] | CatalogModelEntry[] | ModelCatalogObject,
      >(
        catalog: T,
      ): T =>
        filterModelCatalog(
          catalog as string[],
          activeRules,
        ) as unknown as T,
    },
    provider: {
      detectRequest: (req: ProviderRequestInput) =>
        detectProviderRequest(req, activeRules),
      detectResponse: (res: ProviderResponseInput) =>
        detectProviderResponse(res, activeRules),
    },
    harness: {
      inspectGitCommit: (message: string, authorEmail?: string) =>
        inspectGitCommit(message, authorEmail, activeRules),
      inspectEnvironment: (env?: Record<string, string | undefined>) =>
        inspectEnvironment(env, activeRules),
    },
  };
}

export {
  DEFAULT_RULES,
  DEFAULT_RULES_BUNDLE,
  DeclaudeError,
  compileRules,
  mergeRules,
  refreshRulesFromUrl,
  resolveRules,
  detectToolCall,
  guardTool,
  detectMcpRequest,
  createMcpGuard,
  detectHttpRequest,
  createExpressMiddleware,
  createFetchGuard,
  detectRouterRequest,
  detectRouterResponse,
  stripClaudeFromFallbacks,
  inspectSseChunk,
  createSseGuardStream,
  filterModelCatalog,
  detectProviderRequest,
  detectProviderResponse,
  inspectGitCommit,
  inspectEnvironment,
  startProxyServer,
};

export type {
  Boundary,
  CompiledRules,
  Confidence,
  DetectionResult,
  DetectionSignal,
  EnforcementMode,
  GuardOptions,
  HeaderMap,
  RuleBundle,
  ExpressNextFn,
  ExpressResponseLike,
  GuardToolOptions,
  HttpRequestLike,
  McpGuard,
  McpJsonRpcMessage,
  ToolContext,
  CatalogModelEntry,
  ModelCatalogObject,
  RouterRequestBody,
  RouterResponseBody,
  ProviderRequestInput,
  ProviderResponseInput,
  ProxyOptions,
  ProxyServerHandle,
};
