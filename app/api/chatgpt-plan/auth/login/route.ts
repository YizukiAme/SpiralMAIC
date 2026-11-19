import { withAccessCode } from '@/lib/server/with-access-code';
import { planAuthRoute, planJson } from '@/lib/server/chatgpt-plan/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = withAccessCode((request: Request) =>
  planAuthRoute(request, async (session, origin) => {
    const body: unknown = await request.json().catch(() => null);
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      ('accountId' in body && typeof body.accountId !== 'string')
    ) {
      return planJson({ error: 'Choose a saved account or start a new registration.' }, 400);
    }
    const accountId = 'accountId' in body ? (body.accountId as string) : undefined;
    origin.hostname = '127.0.0.1';
    try {
      return planJson(await session.begin(accountId, new URL('/auth/callback', origin).href));
    } catch {
      return planJson(
        { error: 'Could not start ChatGPT sign-in. Check the account and try again.' },
        400,
      );
    }
  }),
);

export const GET = withAccessCode((request: Request) =>
  planAuthRoute(request, async (session) => planJson(await session.poll())),
);

export const DELETE = withAccessCode((request: Request) =>
  planAuthRoute(request, async (session) => {
    await session.cancel();
    return planJson({ cancelled: true });
  }),
);
