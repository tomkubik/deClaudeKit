import { createFetchGuard, detectHttpRequest } from '../tool.js';
import type { GuardOptions } from '../types.js';

/**
 * 1-line wrapper for Next.js App Router Route Handlers (`GET`, `POST`, etc.).
 *
 * @example
 * export const POST = withDeclaude(async (req: Request) => {
 *   return Response.json({ ok: true });
 * });
 */
export function withDeclaude<TArgs extends unknown[]>(
  handler: (request: Request, ...args: TArgs) => Response | Promise<Response>,
  options: GuardOptions = {},
): (request: Request, ...args: TArgs) => Promise<Response> {
  return createFetchGuard(handler, options);
}

/**
 * 1-line Next.js `middleware.ts` helper. Returns a `403` JSON `Response` when
 * Claude is detected, or delegates to `next()` (or returns `undefined` so you
 * can return `NextResponse.next()`).
 */
export function createNextMiddleware(options: GuardOptions = {}) {
  const mode = options.mode ?? 'block';

  return async (
    request: Request,
    next?: () => Response | Promise<Response>,
  ): Promise<Response | undefined> => {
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

    return next ? await next() : undefined;
  };
}
