import {
  chatGPTPlanUnavailableReason,
  localPlanOrigin,
} from '@/lib/server/chatgpt-plan/deployment';
import { getChatGPTPlanSession } from '@/lib/server/chatgpt-plan/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'Content-Type': 'text/plain; charset=utf-8',
};

export async function GET(request: Request): Promise<Response> {
  const origin = localPlanOrigin(request);
  if (chatGPTPlanUnavailableReason() || origin?.hostname !== '127.0.0.1') {
    return new Response('Local sign-in is unavailable.', { status: 403, headers });
  }
  // Next may normalize the internal URL to localhost. The OAuth registration
  // and its code exchange must both use the exact published 127.0.0.1 URI.
  const callback = new URL('/auth/callback', origin);
  callback.search = new URL(request.url).search;
  try {
    await getChatGPTPlanSession().complete(callback);
    return new Response('You can close this tab and return to SpiralMAIC.', { headers });
  } catch {
    return new Response('Sign-in did not complete. Return to SpiralMAIC for details.', {
      status: 400,
      headers,
    });
  }
}
