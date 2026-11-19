import { isSameOriginJsonRequest } from '@/lib/persistence/owner-claim-http';
import { chatGPTPlanUnavailableReason, localPlanOrigin } from './deployment';
import { getChatGPTPlanSession } from './session';

export function planJson(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export function planAuthRoute(
  request: Request,
  handle: (session: ReturnType<typeof getChatGPTPlanSession>, origin: URL) => Promise<Response>,
  statusQuery = false,
): Promise<Response> | Response {
  const unavailable = (reason: string) =>
    planJson({ available: false, connected: false, reason }, statusQuery ? 200 : 503);
  const reason = chatGPTPlanUnavailableReason();
  if (reason) return unavailable(reason);
  const origin = localPlanOrigin(request);
  if (!origin) return unavailable('loopback');
  if (request.method === 'POST' && !isSameOriginJsonRequest(request)) {
    return planJson({ error: 'A same-origin JSON request is required.' }, 403);
  }
  // DELETE has no body. Cross-origin browser writes must never change the local account.
  const site = request.headers.get('sec-fetch-site');
  const browserOrigin = request.headers.get('origin');
  if (
    (site && site !== 'same-origin' && site !== 'none') ||
    (browserOrigin && browserOrigin !== origin.origin)
  ) {
    return planJson({ error: 'Use the local SpiralMAIC page.' }, 403);
  }
  try {
    return handle(getChatGPTPlanSession(), origin).catch(() => unavailable('storage'));
  } catch {
    return unavailable('storage');
  }
}
