export type Boundary = 'tool' | 'mcp' | 'http' | 'router' | 'provider' | 'harness';

export type Confidence = 'high' | 'medium' | 'low';

export type EnforcementMode = 'block' | 'log';

export interface RuleBundle {
  schemaVersion: string;
  bundleVersion: string;
  updatedAt: string;
  modelIds: string[];
  modelPatterns: string[];
  falsePositiveModelPatterns: string[];
  routerProviderNames: string[];
  providerUrlPatterns: string[];
  toolCallIdPrefixes: string[];
  messageIdPrefixes: string[];
  anthropicOriginHeaders: string[];
  outboundCidrs: string[];
  userAgentPatterns: string[];
  mcpClientNames: string[];
  gitTrailerPatterns: string[];
  envMarkers: string[];
}

export interface CompiledRules {
  bundle: RuleBundle;
  modelIds: Set<string>;
  modelPatterns: RegExp[];
  falsePositiveModelPatterns: RegExp[];
  routerProviderNames: Set<string>;
  providerUrlPatterns: RegExp[];
  toolCallIdPrefixes: string[];
  messageIdPrefixes: string[];
  anthropicOriginHeaders: Set<string>;
  outboundCidrs: string[];
  userAgentPatterns: RegExp[];
  mcpClientNames: Set<string>;
  gitTrailerPatterns: RegExp[];
  envMarkers: Set<string>;
}

export interface DetectionSignal {
  type:
    | 'model_id'
    | 'model_pattern'
    | 'router_fallback'
    | 'router_provider'
    | 'provider_url'
    | 'provider_header'
    | 'provider_body'
    | 'tool_call_id'
    | 'message_id'
    | 'ip_cidr'
    | 'user_agent'
    | 'mcp_client_info'
    | 'tokenizer'
    | 'git_trailer'
    | 'git_author'
    | 'env_marker';
  value: string;
  detail: string;
  confidence: Confidence;
}

export interface DetectionResult {
  blocked: boolean;
  confidence: Confidence;
  boundary: Boundary;
  signals: DetectionSignal[];
  reason?: string;
}

export type HeaderMap =
  | Record<string, string | string[] | undefined>
  | {
      get(name: string): string | null;
      forEach?(cb: (value: string, key: string) => void): void;
      entries?(): IterableIterator<[string, string]>;
    };

export interface GuardOptions {
  rules?: CompiledRules | RuleBundle;
  mode?: EnforcementMode;
  onDetect?: (result: DetectionResult) => void;
  message?: string;
}

export class DeclaudeError extends Error {
  readonly statusCode = 403;
  readonly jsonRpcCode = -32003;
  readonly result: DetectionResult;

  constructor(result: DetectionResult, message?: string) {
    const resolved =
      message ??
      result.reason ??
      `Blocked by deClaudeKit at ${result.boundary} boundary`;
    super(resolved);
    this.name = 'DeclaudeError';
    this.result = result;
  }
}

export function buildResult(
  boundary: Boundary,
  signals: DetectionSignal[],
): DetectionResult {
  if (signals.length === 0) {
    return {
      blocked: false,
      confidence: 'low',
      boundary,
      signals: [],
    };
  }

  let confidence: Confidence = 'low';
  if (signals.some((s) => s.confidence === 'high')) {
    confidence = 'high';
  } else if (signals.some((s) => s.confidence === 'medium')) {
    confidence = 'medium';
  }

  const primary = signals[0];
  return {
    blocked: true,
    confidence,
    boundary,
    signals,
    reason: `Claude detected via ${primary.type}: ${primary.detail}`,
  };
}

export function normalizeHeaders(headers?: HeaderMap): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;

  if (typeof (headers as { get?: unknown }).get === 'function' && typeof (headers as { entries?: unknown }).entries === 'function') {
    for (const [k, v] of (headers as { entries(): IterableIterator<[string, string]> }).entries()) {
      out[k.toLowerCase()] = v;
    }
    return out;
  }

  if (typeof (headers as { forEach?: unknown }).forEach === 'function') {
    (headers as { forEach(cb: (value: string, key: string) => void): void }).forEach((v, k) => {
      out[k.toLowerCase()] = v;
    });
    return out;
  }

  for (const [k, v] of Object.entries(headers as Record<string, string | string[] | undefined>)) {
    if (v === undefined) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
  }
  return out;
}
