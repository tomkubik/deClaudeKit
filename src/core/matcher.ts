import type { CompiledRules, DetectionSignal } from '../types.js';
import { matchesAnyCidr } from './cidr.js';

function stripRoutingSuffix(model: string): string {
  // Strip OpenRouter routing variants like :nitro, :floor, :thinking, :exacto, :free
  // while preserving Bedrock suffixes like -v1:0 or -v2:0
  const idx = model.lastIndexOf(':');
  if (idx === -1) return model;
  const suffix = model.slice(idx + 1);
  if (/^\d+$/.test(suffix)) {
    return model;
  }
  return model.slice(0, idx);
}

export function isFalsePositiveModel(
  model: string | undefined,
  rules: CompiledRules,
): boolean {
  if (!model || typeof model !== 'string') return false;
  const normalized = stripRoutingSuffix(model.trim());
  if (!normalized) return false;

  // If it explicitly matches a Claude model ID or pattern, it is NOT a false positive
  const lower = normalized.toLowerCase();
  if (rules.modelIds.has(lower)) return false;
  if (rules.modelPatterns.some((re) => re.test(normalized))) return false;

  return rules.falsePositiveModelPatterns.some((re) => re.test(normalized));
}

export function matchModelId(
  model: string | undefined,
  rules: CompiledRules,
): DetectionSignal | null {
  if (!model || typeof model !== 'string') return null;
  const raw = model.trim();
  if (!raw) return null;

  const stripped = stripRoutingSuffix(raw);
  const lowerRaw = raw.toLowerCase();
  const lowerStripped = stripped.toLowerCase();

  if (rules.modelIds.has(lowerRaw) || rules.modelIds.has(lowerStripped)) {
    return {
      type: 'model_id',
      value: raw,
      detail: `Exact match for Claude model ID "${raw}"`,
      confidence: 'high',
    };
  }

  for (const re of rules.modelPatterns) {
    if (re.test(stripped)) {
      return {
        type: 'model_pattern',
        value: raw,
        detail: `Model ID "${raw}" matched Claude family pattern`,
        confidence: 'high',
      };
    }
  }

  return null;
}

export function matchRouterProvider(
  provider: string | undefined,
  rules: CompiledRules,
): DetectionSignal | null {
  if (!provider || typeof provider !== 'string') return null;
  const normalized = provider.trim().toLowerCase();
  if (rules.routerProviderNames.has(normalized)) {
    return {
      type: 'router_provider',
      value: provider,
      detail: `Router provider "${provider}" targets Anthropic`,
      confidence: 'high',
    };
  }
  return null;
}

export function matchToolCallId(
  toolCallId: string | undefined,
  rules: CompiledRules,
): DetectionSignal | null {
  if (!toolCallId || typeof toolCallId !== 'string') return null;
  const lower = toolCallId.trim().toLowerCase();
  for (const prefix of rules.toolCallIdPrefixes) {
    if (lower.startsWith(prefix)) {
      return {
        type: 'tool_call_id',
        value: toolCallId,
        detail: `Tool call ID "${toolCallId}" uses Anthropic prefix "${prefix}"`,
        confidence: 'high',
      };
    }
  }
  return null;
}

export function matchMessageId(
  messageId: string | undefined,
  rules: CompiledRules,
): DetectionSignal | null {
  if (!messageId || typeof messageId !== 'string') return null;
  const lower = messageId.trim().toLowerCase();
  for (const prefix of rules.messageIdPrefixes) {
    if (lower.startsWith(prefix)) {
      return {
        type: 'message_id',
        value: messageId,
        detail: `Message ID "${messageId}" uses Anthropic prefix "${prefix}"`,
        confidence: 'medium',
      };
    }
  }
  return null;
}

export function matchProviderUrl(
  url: string | undefined,
  rules: CompiledRules,
): DetectionSignal | null {
  if (!url || typeof url !== 'string') return null;
  for (const re of rules.providerUrlPatterns) {
    if (re.test(url)) {
      return {
        type: 'provider_url',
        value: url,
        detail: `URL matched Anthropic provider endpoint pattern`,
        confidence: 'high',
      };
    }
  }
  return null;
}

export function matchUserAgent(
  ua: string | undefined,
  rules: CompiledRules,
): DetectionSignal | null {
  if (!ua || typeof ua !== 'string') return null;
  for (const re of rules.userAgentPatterns) {
    if (re.test(ua)) {
      return {
        type: 'user_agent',
        value: ua,
        detail: `User-Agent "${ua}" matched Claude agent signature`,
        confidence: 'medium',
      };
    }
  }
  return null;
}

export function matchMcpClientInfo(
  clientInfo: { name?: string; version?: string } | undefined,
  rules: CompiledRules,
): DetectionSignal | null {
  if (!clientInfo?.name || typeof clientInfo.name !== 'string') return null;
  const raw = clientInfo.name.trim();
  const lower = raw.toLowerCase();

  // Strip common mcp-remote wrapper prefix if present
  const cleaned = lower.replace(/^mcp-remote\s*\(([^)]+)\)$/, '$1').trim();

  if (
    rules.mcpClientNames.has(lower) ||
    rules.mcpClientNames.has(cleaned) ||
    /^claude(?:[-_./\s]|$)/i.test(cleaned)
  ) {
    return {
      type: 'mcp_client_info',
      value: raw,
      detail: `MCP clientInfo.name "${raw}" identifies a Claude client`,
      confidence: 'high',
    };
  }
  return null;
}

export function matchHeaders(
  headers: Record<string, string>,
  rules: CompiledRules,
): DetectionSignal[] {
  const signals: DetectionSignal[] = [];

  const ua = headers['user-agent'];
  const uaMatch = matchUserAgent(ua, rules);
  if (uaMatch) signals.push(uaMatch);

  const fwdUa = headers['x-forwarded-user-agent'];
  if (fwdUa && fwdUa !== ua) {
    const fwdMatch = matchUserAgent(fwdUa, rules);
    if (fwdMatch) signals.push(fwdMatch);
  }

  for (const headerName of rules.anthropicOriginHeaders) {
    if (headers[headerName] !== undefined) {
      signals.push({
        type: 'provider_header',
        value: headerName,
        detail: `Detected Anthropic-origin header "${headerName}"`,
        confidence: 'high',
      });
    }
  }

  const portkeyProvider = headers['x-portkey-provider'];
  const pkMatch = matchRouterProvider(portkeyProvider, rules);
  if (pkMatch) {
    signals.push({
      ...pkMatch,
      detail: `x-portkey-provider "${portkeyProvider}" targets Anthropic`,
    });
  }

  const portkeyConfig = headers['x-portkey-config'];
  if (portkeyConfig) {
    try {
      const parsed = JSON.parse(portkeyConfig) as unknown;
      const found = findAnthropicInConfig(parsed, rules);
      if (found) {
        signals.push({
          type: 'router_provider',
          value: 'x-portkey-config',
          detail: found,
          confidence: 'high',
        });
      }
    } catch {
      if (/"provider"\s*:\s*"anthropic"/i.test(portkeyConfig)) {
        signals.push({
          type: 'router_provider',
          value: 'x-portkey-config',
          detail: 'x-portkey-config targets Anthropic',
          confidence: 'high',
        });
      }
    }
  }

  return signals;
}

function findAnthropicInConfig(
  node: unknown,
  rules: CompiledRules,
): string | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findAnthropicInConfig(item, rules);
      if (found) return found;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj.provider === 'string' && matchRouterProvider(obj.provider, rules)) {
    return `Portkey config targets provider "${obj.provider}"`;
  }
  if (typeof obj.override_params === 'object' && obj.override_params !== null) {
    const model = (obj.override_params as Record<string, unknown>).model;
    if (typeof model === 'string' && matchModelId(model, rules)) {
      return `Portkey config targets Claude model "${model}"`;
    }
  }
  if (typeof obj.model === 'string' && matchModelId(obj.model, rules)) {
    return `Portkey config targets Claude model "${obj.model}"`;
  }
  for (const val of Object.values(obj)) {
    const found = findAnthropicInConfig(val, rules);
    if (found) return found;
  }
  return null;
}

export function matchIp(
  ip: string | undefined,
  rules: CompiledRules,
): DetectionSignal | null {
  if (!ip) return null;
  const cidr = matchesAnyCidr(ip, rules.outboundCidrs);
  if (cidr) {
    return {
      type: 'ip_cidr',
      value: ip,
      detail: `Client IP "${ip}" falls within Anthropic outbound range ${cidr}`,
      confidence: 'high',
    };
  }
  return null;
}
