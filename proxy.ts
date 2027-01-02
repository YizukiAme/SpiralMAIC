import {
  DEPRECATED_PROVIDER_HEADERS,
  PROVIDER_MIGRATION_URL,
} from '@/lib/config/provider-migration';

import {
  chatGPTPlanUnavailableReason,
  localPlanOrigin,
} from '@/lib/server/chatgpt-plan/deployment';
import { NextRequest, NextResponse } from 'next/server';
import { isWorkbenchEntryEnabled } from '@/lib/workbench/entry-gate';
import { ACCESS_TOKEN_COOKIE, verifyAccessToken } from '@/lib/server/access-token';
import {
  anonymousOwnerForNavigation,
  type NavigationIdentity,
} from '@/lib/server/identity/navigation';
import { isPersonalInstallation } from '@/lib/server/identity';
import { isFromThisSite, isKnownHost } from '@/lib/server/request-origin';

/**
 * Let the request through, carrying the anonymous owner a page request
 * establishes: the cookie is set on the page response, and the forwarded
 * request carries it too, so the page and every request it sends resolve one
 * owner (see `lib/server/identity/navigation.ts`).
 */
function next(request: NextRequest, identity: NavigationIdentity | undefined): NextResponse {
  if (!identity) return NextResponse.next();
  const headers = new Headers(request.headers);
  headers.set('cookie', identity.requestCookie);
  const response = NextResponse.next({ request: { headers } });
  response.headers.append('set-cookie', identity.setCookie);
  return response;
}

function forbidden(pathname: string, message: string): NextResponse {
  return pathname.startsWith('/api/')
    ? NextResponse.json({ success: false, errorCode: 'FORBIDDEN', error: message }, { status: 403 })
    : new NextResponse(message, { status: 403 });
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // A background generation job no longer has the browser request. Enforce the
  // local installation boundary at ingress, before any API can enqueue it.
  if (pathname.startsWith('/api/') && chatGPTPlanUnavailableReason() === null) {
    const local = localPlanOrigin(request);
    const origin = request.headers.get('origin');
    const site = request.headers.get('sec-fetch-site');
    if (
      !local ||
      (origin && origin !== local.origin) ||
      site === 'cross-site' ||
      site === 'same-site'
    ) {
      return NextResponse.json(
        { error: 'This personal installation accepts same-origin local requests only.' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } },
      );
    }
  }

  // This machine-only route verifies its own signed gateway request in Node.
  if (pathname === '/api/sandbox/preview/resolve') return NextResponse.next();

  // A write a browser sends for another site's page is refused. `none` is the
  // user's own action, and a client that is not a browser says nothing.
  if (
    !READ_METHODS.has(request.method) &&
    request.headers.get('sec-fetch-site') !== 'none' &&
    !isFromThisSite(request)
  ) {
    return forbidden(
      pathname,
      'Writes are accepted from this site only. Behind a reverse proxy that changes the Host ' +
        "header, set OPENMAIC_APP_ORIGIN to this site's address and restart.",
    );
  }

  const accessCode = process.env.ACCESS_CODE;

  // A personal installation without an access code answers only to its own address.
  if (
    !accessCode &&
    pathname !== '/api/health' &&
    !isKnownHost(request.headers) &&
    isPersonalInstallation()
  ) {
    return forbidden(
      pathname,
      "This server does not know this host name. Set OPENMAIC_APP_ORIGIN to this site's address, " +
        'for example https://openmaic.example.com, and restart.',
    );
  }

  // Keep the workbench unreachable unless both its public affordance and the
  // durable server runtime are configured. Next.js 16 proxies run on Node, so
  // this can use the same complete gate as the workbench startup path.
  if (
    (pathname === '/workbench' || pathname.startsWith('/workbench/')) &&
    !isWorkbenchEntryEnabled()
  ) {
    return new NextResponse('Not found', { status: 404 });
  }

  // One anonymous owner per browser, established on the page response before
  // any API request can mint its own.
  const identity = anonymousOwnerForNavigation({
    method: request.method,
    headers: request.headers,
    pathname,
  });

  // Keep the existing access gate ahead of migration errors.
  const forward = () => {
    if (pathname.startsWith('/api/') && pathname !== '/api/health') {
      const deprecated = DEPRECATED_PROVIDER_HEADERS.filter((name) => request.headers.has(name));
      if (deprecated.length) {
        return NextResponse.json(
          {
            success: false,
            errorCode: 'INVALID_REQUEST',
            error: `Remove deprecated provider headers: ${deprecated.join(', ')}. Configure providers and slots in OpenMAIC instead. Migration: ${PROVIDER_MIGRATION_URL}`,
          },
          { status: 400 },
        );
      }
    }
    return next(request, identity);
  };

  if (!accessCode) {
    return forward();
  }

  // Whitelist: access-code endpoints, health check
  if (pathname.startsWith('/api/access-code/') || pathname === '/api/health') {
    return forward();
  }

  // Check cookie — validate HMAC signature, not just existence
  const cookie = request.cookies.get(ACCESS_TOKEN_COOKIE);
  if (cookie?.value && verifyAccessToken(cookie.value, accessCode)) {
    return forward();
  }

  // API requests without valid cookie → 401
  if (pathname.startsWith('/api/')) {
    return NextResponse.json(
      { success: false, errorCode: 'INVALID_REQUEST', error: 'Access code required' },
      { status: 401 },
    );
  }

  // Page requests → let through, frontend shows modal
  return next(request, identity);
}

export const config = {
  // The duplex machine route authenticates its signed descriptor itself. Proxy
  // forwarding buffers POST bodies and would deadlock a bidirectional stream.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|logos/|api/sandbox/preview/tunnel$).*)'],
};
