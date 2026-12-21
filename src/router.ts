import {
  isFalsePositiveModel,
  matchHeaders,
  matchMessageId,
  matchModelId,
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

export interface RouterRequestBody {
  model?: string;
  models?: string[];
  provider?: {
    order?: string[];
    only?: string[];
    ignore?: string[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface RouterResponseBody {
  id?: string;
  type?: string;
  model?: string;
  provider?: string;
  stop_reason?: string;
  choices?: Array<{
    message?: {
      tool_calls?: Array<{ id?: string; [key: string]: unknown }>;
      [key: string]: unknown;
    };
    delta?: {
      tool_calls?: Array<{ id?: string; [key: string]: unknown }>;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  }>;
  // OpenAI Responses API fields
  response?: {
    id?: string;
    model?: string;
    provider?: string;
    output?: Array<{ id?: string; call_id?: string; [key: string]: unknown }>;
    [key: string]: unknown;
  };
  output?: Array<{ id?: string; call_id?: string; [key: string]: unknown }>;
  // Anthropic Messages API fields
  message?: {
    id?: string;
    type?: string;
    model?: string;
    [key: string]: unknown;
  };
  content?: Array<{ id?: string; type?: string; [key: string]: unknown }>;
  content_block?: { id?: string; type?: string; [key: string]: unknown };
  [key: string]: unknown;
}

/**
 * Inspect a request sent to a model router (OpenAI Chat Completions,
 * OpenAI Responses API, or Anthropic Messages API) including OpenRouter
 * fallback `models[]` arrays and provider routing preferences.
 */
export function detectRouterRequest(
  body: RouterRequestBody | undefined,
  headers?: HeaderMap,
  rules?: CompiledRules | RuleBundle,
): DetectionResult {
  const compiled = resolveRules(rules);
  const signals: DetectionSignal[] = [];

  if (body && typeof body === 'object') {
    const modelMatch = matchModelId(body.model, compiled);
    if (modelMatch) signals.push(modelMatch);

    if (Array.isArray(body.models)) {
      for (const fallbackModel of body.models) {
        const fbMatch = matchModelId(fallbackModel, compiled);
        if (fbMatch) {
          signals.push({
            type: 'router_fallback',
            value: fallbackModel,
            detail: `Fallback models[] array includes Claude model "${fallbackModel}"`,
            confidence: 'high',
          });
        }
      }
    }

    if (body.provider && typeof body.provider === 'object') {
      for (const key of ['order', 'only'] as const) {
        const list = body.provider[key];
        if (Array.isArray(list)) {
          for (const p of list) {
            const pMatch = matchRouterProvider(p, compiled);
            if (pMatch) {
              signals.push({
                ...pMatch,
                detail: `provider.${key} includes "${p}"`,
              });
            }
          }
        }
      }
    }
  }

  if (headers) {
    signals.push(...matchHeaders(normalizeHeaders(headers), compiled));
  }

  return buildResult('router', signals);
}

/**
 * Return a cloned router request payload with Claude models removed from `models[]`
 * and `"Anthropic"` added to `provider.ignore` (OpenRouter-compatible).
 */
export function stripClaudeFromFallbacks<T extends RouterRequestBody>(
  body: T,
  rules?: CompiledRules | RuleBundle,
): T & { provider: { order?: string[]; only?: string[]; ignore: string[]; [key: string]: unknown } } {
  const compiled = resolveRules(rules);
  const cloned: RouterRequestBody = { ...body };

  if (Array.isArray(body.models)) {
    cloned.models = body.models.filter((m) => !matchModelId(m, compiled));
  }

  const existingProvider =
    body.provider && typeof body.provider === 'object'
      ? { ...body.provider }
      : {};

  if (Array.isArray(existingProvider.order)) {
    existingProvider.order = existingProvider.order.filter(
      (p) => !matchRouterProvider(p, compiled),
    );
  }
  if (Array.isArray(existingProvider.only)) {
    existingProvider.only = existingProvider.only.filter(
      (p) => !matchRouterProvider(p, compiled),
    );
  }

  const ignoreSet = new Set<string>(
    Array.isArray(existingProvider.ignore) ? existingProvider.ignore : [],
  );
  ignoreSet.add('Anthropic');
  existingProvider.ignore = [...ignoreSet];

  cloned.provider = existingProvider;
  return cloned as T & { provider: { order?: string[]; only?: string[]; ignore: string[]; [key: string]: unknown } };
}

/**
 * Inspect a response from a model router across OpenAI Chat Completions,
 * OpenAI Responses API, and Anthropic Messages schemas.
 *
 * Includes a false-positive guard for open-weight inference providers
 * (e.g., Fireworks AI) that expose Anthropic-compatible `/v1/messages` shapes.
 */
export function detectRouterResponse(
  body: RouterResponseBody | undefined,
  headers?: HeaderMap,
  rules?: CompiledRules | RuleBundle,
): DetectionResult {
  const compiled = resolveRules(rules);
  const signals: DetectionSignal[] = [];
  const normalizedHeaders = normalizeHeaders(headers);

  if (body && typeof body === 'object') {
    const resolvedModel = body.model ?? body.response?.model ?? body.message?.model;
    const isKnownNonClaude = isFalsePositiveModel(resolvedModel, compiled);

    // 1. Check resolved model ID (authoritative across all schemas)
    const modelMatch = matchModelId(resolvedModel, compiled);
    if (modelMatch) signals.push(modelMatch);

    // 2. Check OpenRouter / router top-level provider field
    const resolvedProvider = body.provider ?? body.response?.provider;
    if (!isKnownNonClaude) {
      const providerMatch = matchRouterProvider(resolvedProvider, compiled);
      if (providerMatch) signals.push(providerMatch);
    }

    // 3. OpenAI Chat Completions tool_calls[].id (toolu_*, toolu_bdrk_*, toolu_vrtx_*)
    if (Array.isArray(body.choices)) {
      for (const choice of body.choices) {
        const msgCalls = choice.message?.tool_calls;
        if (Array.isArray(msgCalls)) {
          for (const call of msgCalls) {
            const tcMatch = matchToolCallId(call.id, compiled);
            if (tcMatch) signals.push(tcMatch);
          }
        }
        const deltaCalls = choice.delta?.tool_calls;
        if (Array.isArray(deltaCalls)) {
          for (const call of deltaCalls) {
            const tcMatch = matchToolCallId(call.id, compiled);
            if (tcMatch) signals.push(tcMatch);
          }
        }
      }
    }

    // 4. OpenAI Responses API output[].call_id / output[].id
    const outputs = body.output ?? body.response?.output;
    if (Array.isArray(outputs)) {
      for (const item of outputs) {
        const callMatch = matchToolCallId(item.call_id, compiled);
        if (callMatch) signals.push(callMatch);
        const idMatch = matchToolCallId(item.id, compiled);
        if (idMatch) signals.push(idMatch);
      }
    }

    // 5. Anthropic Messages API content[].id / content_block.id
    if (Array.isArray(body.content)) {
      for (const block of body.content) {
        const tcMatch = matchToolCallId(block.id, compiled);
        if (tcMatch) signals.push(tcMatch);
      }
    }
    if (body.content_block?.id) {
      const tcMatch = matchToolCallId(body.content_block.id, compiled);
      if (tcMatch) signals.push(tcMatch);
    }

    // 6. Header signals
    const headerSignals = matchHeaders(normalizedHeaders, compiled);
    signals.push(...headerSignals);

    // 7. Message ID prefix ONLY if model is not a known open-weight host AND
    //    either corroborated by an Anthropic-origin header or explicit provider
    if (!isKnownNonClaude) {
      const msgId = body.id ?? body.message?.id ?? body.response?.id;
      const msgMatch = matchMessageId(msgId, compiled);
      const hasAnthropicHeader = headerSignals.some(
        (s) => s.type === 'provider_header' || s.type === 'router_provider',
      );
      if (msgMatch && (hasAnthropicHeader || signals.length > 0)) {
        signals.push(msgMatch);
      }
    }
  } else if (headers) {
    signals.push(...matchHeaders(normalizedHeaders, compiled));
  }

  return buildResult('router', signals);
}

/**
 * Inspect a single Server-Sent Events (SSE) line from OpenAI Chat Completions,
 * OpenAI Responses (`response.created`), or Anthropic Messages (`message_start`).
 * Allows aborting on chunk #1 before any content tokens are delivered.
 */
export function inspectSseChunk(
  line: string,
  rules?: CompiledRules | RuleBundle,
): DetectionResult {
  const trimmed = line.trim();
  if (!trimmed.startsWith('data:')) {
    return buildResult('router', []);
  }

  const payload = trimmed.slice(5).trim();
  if (!payload || payload === '[DONE]') {
    return buildResult('router', []);
  }

  try {
    const parsed = JSON.parse(payload) as RouterResponseBody;
    return detectRouterResponse(parsed, undefined, rules);
  } catch {
    return buildResult('router', []);
  }
}

/**
 * Web TransformStream that inspects SSE lines in flight and aborts the stream
 * with a DeclaudeError on the first chunk identifying Claude.
 */
export function createSseGuardStream(
  options: GuardOptions = {},
): TransformStream<Uint8Array, Uint8Array> {
  const mode = options.mode ?? 'block';
  const decoder = new TextDecoder();
  let buffer = '';
  let alreadyNotified = false;

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const result = inspectSseChunk(line, options.rules);
        if (result.blocked) {
          if (!alreadyNotified) {
            alreadyNotified = true;
            options.onDetect?.(result);
          }
          if (mode === 'block') {
            controller.error(new DeclaudeError(result, options.message));
            return;
          }
        }
      }

      controller.enqueue(chunk);
    },
    flush(controller) {
      if (!buffer) return;
      const result = inspectSseChunk(buffer, options.rules);
      if (result.blocked) {
        if (!alreadyNotified) {
          alreadyNotified = true;
          options.onDetect?.(result);
        }
        if (mode === 'block') {
          controller.error(new DeclaudeError(result, options.message));
        }
      }
    },
  });
}

export interface CatalogModelEntry {
  id?: string;
  canonical_slug?: string;
  name?: string;
  architecture?: {
    tokenizer?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface ModelCatalogObject {
  data: CatalogModelEntry[];
  [key: string]: unknown;
}

function isClaudeCatalogEntry(
  entry: string | CatalogModelEntry,
  compiled: CompiledRules,
): boolean {
  if (typeof entry === 'string') {
    return matchModelId(entry, compiled) !== null;
  }
  if (matchModelId(entry.id, compiled)) return true;
  if (matchModelId(entry.canonical_slug, compiled)) return true;

  const tokenizer = entry.architecture?.tokenizer;
  if (typeof tokenizer === 'string' && tokenizer.trim().toLowerCase() === 'claude') {
    return true;
  }
  return false;
}

/**
 * Filter Claude entries out of OpenRouter `/api/v1/models` (`{ data: [...] }`),
 * Nous `model-catalog.json` arrays, or plain string model ID arrays.
 */
export function filterModelCatalog(
  catalog: string[],
  rules?: CompiledRules | RuleBundle,
): string[];
export function filterModelCatalog<T extends CatalogModelEntry>(
  catalog: T[],
  rules?: CompiledRules | RuleBundle,
): T[];
export function filterModelCatalog<T extends ModelCatalogObject>(
  catalog: T,
  rules?: CompiledRules | RuleBundle,
): T;
export function filterModelCatalog(
  catalog: string[] | CatalogModelEntry[] | ModelCatalogObject,
  rules?: CompiledRules | RuleBundle,
): string[] | CatalogModelEntry[] | ModelCatalogObject {
  const compiled = resolveRules(rules);

  if (Array.isArray(catalog)) {
    return catalog.filter((entry) => !isClaudeCatalogEntry(entry, compiled)) as
      | string[]
      | CatalogModelEntry[];
  }

  if (catalog && typeof catalog === 'object' && Array.isArray(catalog.data)) {
    return {
      ...catalog,
      data: catalog.data.filter((entry) => !isClaudeCatalogEntry(entry, compiled)),
    };
  }

  return catalog;
}
