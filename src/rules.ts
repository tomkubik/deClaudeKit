import { readFileSync } from 'node:fs';
import type { CompiledRules, RuleBundle } from './types.js';

function loadBundledRules(): RuleBundle {
  const candidates = [
    new URL('../rules/rules.v1.json', import.meta.url),
    new URL('../../rules/rules.v1.json', import.meta.url),
  ];

  let lastErr: unknown;
  for (const url of candidates) {
    try {
      const raw = readFileSync(url, 'utf8');
      return JSON.parse(raw) as RuleBundle;
    } catch (err) {
      lastErr = err;
    }
  }

  throw new Error(
    `Failed to load bundled rules/rules.v1.json: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
  );
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compilePattern(pattern: string): RegExp {
  return new RegExp(pattern, 'i');
}

export function compileRules(bundle: RuleBundle): CompiledRules {
  return {
    bundle,
    modelIds: new Set(bundle.modelIds.map((id) => id.trim().toLowerCase())),
    modelPatterns: bundle.modelPatterns.map(compilePattern),
    falsePositiveModelPatterns: bundle.falsePositiveModelPatterns.map(compilePattern),
    routerProviderNames: new Set(
      bundle.routerProviderNames.map((p) => p.trim().toLowerCase()),
    ),
    providerUrlPatterns: bundle.providerUrlPatterns.map(compilePattern),
    toolCallIdPrefixes: bundle.toolCallIdPrefixes.map((p) => p.toLowerCase()),
    messageIdPrefixes: bundle.messageIdPrefixes.map((p) => p.toLowerCase()),
    anthropicOriginHeaders: new Set(
      bundle.anthropicOriginHeaders.map((h) => h.trim().toLowerCase()),
    ),
    outboundCidrs: [...bundle.outboundCidrs],
    userAgentPatterns: bundle.userAgentPatterns.map((p) =>
      new RegExp(escapeRegExp(p), 'i'),
    ),
    mcpClientNames: new Set(
      bundle.mcpClientNames.map((n) => n.trim().toLowerCase()),
    ),
    gitTrailerPatterns: bundle.gitTrailerPatterns.map(compilePattern),
    envMarkers: new Set(bundle.envMarkers),
  };
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}

export function mergeRules(
  base: RuleBundle,
  override: Partial<RuleBundle>,
): RuleBundle {
  return {
    schemaVersion: override.schemaVersion ?? base.schemaVersion,
    bundleVersion: override.bundleVersion ?? base.bundleVersion,
    updatedAt: override.updatedAt ?? base.updatedAt,
    modelIds: dedupe([...base.modelIds, ...(override.modelIds ?? [])]),
    modelPatterns: dedupe([
      ...base.modelPatterns,
      ...(override.modelPatterns ?? []),
    ]),
    falsePositiveModelPatterns: dedupe([
      ...base.falsePositiveModelPatterns,
      ...(override.falsePositiveModelPatterns ?? []),
    ]),
    routerProviderNames: dedupe([
      ...base.routerProviderNames,
      ...(override.routerProviderNames ?? []),
    ]),
    providerUrlPatterns: dedupe([
      ...base.providerUrlPatterns,
      ...(override.providerUrlPatterns ?? []),
    ]),
    toolCallIdPrefixes: dedupe([
      ...base.toolCallIdPrefixes,
      ...(override.toolCallIdPrefixes ?? []),
    ]),
    messageIdPrefixes: dedupe([
      ...base.messageIdPrefixes,
      ...(override.messageIdPrefixes ?? []),
    ]),
    anthropicOriginHeaders: dedupe([
      ...base.anthropicOriginHeaders,
      ...(override.anthropicOriginHeaders ?? []),
    ]),
    outboundCidrs: dedupe([
      ...base.outboundCidrs,
      ...(override.outboundCidrs ?? []),
    ]),
    userAgentPatterns: dedupe([
      ...base.userAgentPatterns,
      ...(override.userAgentPatterns ?? []),
    ]),
    mcpClientNames: dedupe([
      ...base.mcpClientNames,
      ...(override.mcpClientNames ?? []),
    ]),
    gitTrailerPatterns: dedupe([
      ...base.gitTrailerPatterns,
      ...(override.gitTrailerPatterns ?? []),
    ]),
    envMarkers: dedupe([...base.envMarkers, ...(override.envMarkers ?? [])]),
  };
}

export const DEFAULT_RULES_BUNDLE: RuleBundle = loadBundledRules();
export const DEFAULT_RULES: CompiledRules = compileRules(DEFAULT_RULES_BUNDLE);

export function resolveRules(rules?: CompiledRules | RuleBundle): CompiledRules {
  if (!rules) return DEFAULT_RULES;
  if ('bundle' in rules && rules.modelIds instanceof Set) {
    return rules;
  }
  return compileRules(rules as RuleBundle);
}

export interface RefreshRulesOptions {
  etag?: string;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}

export interface RefreshRulesResult {
  updated: boolean;
  etag?: string;
  rules?: CompiledRules;
  bundle?: RuleBundle;
}

/**
 * Lightweight ETag-aware helper for fetching an updated rules.v1.json bundle
 * from GitHub Raw, a release asset, or a CDN when the harvester is wired up.
 */
export async function refreshRulesFromUrl(
  url: string,
  options: RefreshRulesOptions = {},
): Promise<RefreshRulesResult> {
  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  const headers: Record<string, string> = {};
  if (options.etag) {
    headers['If-None-Match'] = options.etag;
  }

  const res = await fetchImpl(url, { headers, signal: options.signal });
  if (res.status === 304) {
    return { updated: false, etag: options.etag };
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch rules from ${url}: HTTP ${res.status}`);
  }

  const bundle = (await res.json()) as RuleBundle;
  if (!bundle || !Array.isArray(bundle.modelIds) || !Array.isArray(bundle.outboundCidrs)) {
    throw new Error(`Invalid rule bundle received from ${url}`);
  }

  return {
    updated: true,
    etag: res.headers.get('etag') ?? undefined,
    bundle,
    rules: compileRules(bundle),
  };
}
