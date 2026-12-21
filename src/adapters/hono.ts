import { detectHttpRequest } from '../tool.js';
import type { GuardOptions, HeaderMap } from '../types.js';

export interface HonoContextLike {
  req: {
    raw?: Request;
    url?: string;
    header?: (() => Record<string, string>) & ((name: string) => string | undefined);
  };
  json(data: unknown, status?: number): Response;
}

/**
 * 1-line Hono middleware (works on Cloudflare Workers, Bun, Deno, Node).
 *
 * @example
 * app.use('*', declaudeHono());
 */
export function declaudeHono(options: GuardOptions = {}) {
  const mode = options.mode ?? 'block';

  return async (
    c: HonoContextLike,
    next: () => Promise<void>,
  ): Promise<Response | void> => {
    const headers: HeaderMap | undefined = c.req.raw?.headers
      ? c.req.raw.headers
      : typeof c.req.header === 'function'
        ? c.req.header()
        : undefined;
    const url = c.req.raw?.url ?? c.req.url;

    const result = detectHttpRequest({ headers, url }, options.rules);
    if (result.blocked) {
      options.onDetect?.(result);
      if (mode === 'block') {
        return c.json(
          {
            error: 'declaudekit_blocked',
            message:
              options.message ??
              result.reason ??
              'Access denied: Claude-powered clients are not permitted.',
            boundary: result.boundary,
            confidence: result.confidence,
            signals: result.signals,
          },
          403,
        );
      }
    }

    await next();
  };
}
