import {
  isFalsePositiveModel,
  matchHeaders,
  matchMessageId,
  matchModelId,
  matchProviderUrl,
  matchToolCallId,
} from './core/matcher.js';
import { resolveRules } from './rules.js';
import type {
  CompiledRules,
  DetectionResult,
  DetectionSignal,
  HeaderMap,
  RuleBundle,
} from './types.js';
import { buildResult, normalizeHeaders } from './types.js';

export interface ProviderRequestInput {
  url?: string;
  headers?: HeaderMap;
  body?: {
    model?: string;
    modelId?: string;
    anthropic_version?: string;
    [key: string]: unknown;
  };
}

export interface ProviderResponseInput {
  url?: string;
  headers?: HeaderMap;
  body?: {
    id?: string;
    type?: string;
    model?: string;
    stop_reason?: string;
    content?: Array<{ id?: string; type?: string; [key: string]: unknown }>;
    [key: string]: unknown;
  };
}

/**
 * Detect Claude usage on direct provider requests across Anthropic Direct,
 * AWS Bedrock, Google Vertex AI, Azure AI Foundry, Databricks Mosaic AI,
 * Snowflake Cortex, Oracle OCI, and IBM watsonx.
 */
export function detectProviderRequest(
  req: ProviderRequestInput,
  rules?: CompiledRules | RuleBundle,
): DetectionResult {
  const compiled = resolveRules(rules);
  const signals: DetectionSignal[] = [];

  const urlMatch = matchProviderUrl(req.url, compiled);
  if (urlMatch) signals.push(urlMatch);

  // Extract model ID embedded in Vertex AI URLs (/publishers/anthropic/models/{model_id}:...)
  if (req.url) {
    const vertexMatch = /\/publishers\/anthropic\/models\/([^/:?#]+)/i.exec(req.url);
    if (vertexMatch) {
      const mMatch = matchModelId(vertexMatch[1], compiled);
      if (mMatch) signals.push(mMatch);
    }
  }

  const candidateModel = req.body?.model ?? req.body?.modelId;
  const modelMatch = matchModelId(candidateModel, compiled);
  if (modelMatch) signals.push(modelMatch);

  // Bedrock / Vertex native body marker: "anthropic_version": "bedrock-..." or "vertex-..."
  const av = req.body?.anthropic_version;
  if (typeof av === 'string' && /^(bedrock|vertex)-\d{4}-\d{2}-\d{2}/i.test(av.trim())) {
    signals.push({
      type: 'provider_body',
      value: av,
      detail: `Request body declares anthropic_version "${av}"`,
      confidence: 'high',
    });
  }

  if (req.headers) {
    signals.push(...matchHeaders(normalizeHeaders(req.headers), compiled));
  }

  return buildResult('provider', signals);
}

/**
 * Detect Claude usage on direct provider responses.
 * Resolves custom deployment aliases (e.g., Azure AI Foundry `"my-corp-llm"`
 * or Bedrock custom application inference profiles) using the returned `model`
 * field, `toolu_*` IDs, and Anthropic-origin headers.
 */
export function detectProviderResponse(
  res: ProviderResponseInput,
  rules?: CompiledRules | RuleBundle,
): DetectionResult {
  const compiled = resolveRules(rules);
  const signals: DetectionSignal[] = [];
  const normalizedHeaders = normalizeHeaders(res.headers);

  const urlMatch = matchProviderUrl(res.url, compiled);
  if (urlMatch) signals.push(urlMatch);

  const model = res.body?.model;
  const isKnownNonClaude = isFalsePositiveModel(model, compiled);

  const modelMatch = matchModelId(model, compiled);
  if (modelMatch) signals.push(modelMatch);

  if (Array.isArray(res.body?.content)) {
    for (const block of res.body.content) {
      const tcMatch = matchToolCallId(block.id, compiled);
      if (tcMatch) signals.push(tcMatch);
    }
  }

  const headerSignals = matchHeaders(normalizedHeaders, compiled);
  signals.push(...headerSignals);

  // Guard against Fireworks / open-weight hosts returning Anthropic-shaped JSON
  if (!isKnownNonClaude && res.body?.id) {
    const msgMatch = matchMessageId(res.body.id, compiled);
    const corroborated =
      signals.length > 0 ||
      headerSignals.some((s) => s.type === 'provider_header');
    if (msgMatch && corroborated) {
      signals.push(msgMatch);
    }
  }

  return buildResult('provider', signals);
}
