import { withAccessCode } from '@/lib/server/with-access-code';
import { planAuthRoute, planJson } from '@/lib/server/chatgpt-plan/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAccessCode((request: Request) =>
  planAuthRoute(
    request,
    async (session) => planJson({ available: true, ...(await session.status()) }),
    true,
  ),
);

export const DELETE = withAccessCode((request: Request) =>
  planAuthRoute(request, async (session) => planJson(await session.logout())),
);
