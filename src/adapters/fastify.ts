import { detectHttpRequest } from '../tool.js';
import type { GuardOptions, HeaderMap } from '../types.js';

export interface FastifyRequestLike {
  headers?: HeaderMap;
  ip?: string;
  url?: string;
}

export interface FastifyReplyLike {
  code(statusCode: number): FastifyReplyLike;
  send(payload: unknown): unknown;
}

export interface FastifyInstanceLike {
  addHook(
    name: 'onRequest',
    hook: (request: FastifyRequestLike, reply: FastifyReplyLike) => Promise<void>,
  ): unknown;
}

/**
 * Fastify `onRequest` hook returning HTTP 403 JSON when Claude is detected.
 *
 * @example
 * fastify.addHook('onRequest', declaudeFastifyHook());
 */
export function declaudeFastifyHook(options: GuardOptions = {}) {
  const mode = options.mode ?? 'block';

  return async (
    request: FastifyRequestLike,
    reply: FastifyReplyLike,
  ): Promise<void> => {
    const result = detectHttpRequest(
      { headers: request.headers, ip: request.ip, url: request.url },
      options.rules,
    );

    if (result.blocked) {
      options.onDetect?.(result);
      if (mode === 'block') {
        await reply.code(403).send({
          error: 'declaudekit_blocked',
          message:
            options.message ??
            result.reason ??
            'Access denied: Claude-powered clients are not permitted.',
          boundary: result.boundary,
          confidence: result.confidence,
          signals: result.signals,
        });
      }
    }
  };
}

/**
 * 1-line Fastify plugin.
 *
 * @example
 * await fastify.register(declaudeFastifyPlugin, { mode: 'block' });
 */
export async function declaudeFastifyPlugin(
  fastify: FastifyInstanceLike,
  options: GuardOptions = {},
): Promise<void> {
  fastify.addHook('onRequest', declaudeFastifyHook(options));
}
