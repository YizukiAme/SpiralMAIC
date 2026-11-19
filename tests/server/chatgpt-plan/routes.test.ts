import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from '@/proxy';

const session = vi.hoisted(() => ({
  status: vi.fn(),
  begin: vi.fn(),
  complete: vi.fn(),
  logout: vi.fn(),
  poll: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock('@/lib/server/chatgpt-plan/session', () => ({ getChatGPTPlanSession: () => session }));
import * as auth from '@/app/api/chatgpt-plan/auth/route';
import * as login from '@/app/api/chatgpt-plan/auth/login/route';
import * as callback from '@/app/auth/callback/route';

const url = 'http://127.0.0.1:3131';
const jsonPost = {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: '{}',
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('OPENMAIC_CHATGPT_PLAN_ENABLED', 'true');
  vi.stubEnv('OPENMAIC_PUBLISH_ADDRESS', '127.0.0.1');
  vi.stubEnv('OWNER_SINGLE_USER', 'true');
  vi.stubEnv('ACCESS_CODE', '');
});
afterEach(() => vi.unstubAllEnvs());

describe('local ChatGPT plan routes', () => {
  it('reports the disabled state without opening the credential store', async () => {
    vi.stubEnv('OPENMAIC_CHATGPT_PLAN_ENABLED', '');
    const response = await auth.GET(new Request(url));
    expect(await response.json()).toMatchObject({
      available: false,
      connected: false,
      reason: 'disabled',
    });
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(session.status).not.toHaveBeenCalled();
  });

  it('uses the incoming local port for both browser registration and the callback', async () => {
    session.begin.mockResolvedValue({ authorizationUrl: 'https://auth.openai.com/example' });
    const headers = { ...jsonPost.headers, host: 'localhost:4100' };
    const started = await login.POST(new Request(url, { ...jsonPost, headers }));
    expect(started.status).toBe(200);
    expect(session.begin).toHaveBeenCalledWith(undefined, 'http://127.0.0.1:4100/auth/callback');
    const response = await callback.GET(
      new Request(url + '/auth/callback?state=sample', {
        headers: { host: '127.0.0.1:4100', 'sec-fetch-site': 'cross-site' },
      }),
    );
    expect(response.status).toBe(200);
    expect(session.complete.mock.calls[0]?.[0].href).toBe(
      'http://127.0.0.1:4100/auth/callback?state=sample',
    );
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await response.text()).not.toContain('sample');
  });

  it('protects account changes with the existing access gate and checks browser origin', async () => {
    vi.stubEnv('ACCESS_CODE', 'test-only');
    expect((await login.POST(new Request(url, jsonPost))).status).toBe(401);
    vi.stubEnv('ACCESS_CODE', '');
    expect(
      (
        await login.POST(
          new Request(url, {
            ...jsonPost,
            headers: { ...jsonPost.headers, origin: 'https://example.org' },
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await auth.DELETE(
          new Request(url, { method: 'DELETE', headers: { 'sec-fetch-site': 'cross-site' } }),
        )
      ).status,
    ).toBe(403);
    expect(session.begin).not.toHaveBeenCalled();
    expect(session.logout).not.toHaveBeenCalled();
  });

  it('uses the published browser origin when Next listens on all interfaces inside a container', async () => {
    session.begin.mockResolvedValue({ authorizationUrl: 'https://auth.openai.com/example' });
    const options = {
      ...jsonPost,
      headers: { ...jsonPost.headers, host: '127.0.0.1:4100', origin: 'http://127.0.0.1:4100' },
    };
    expect(
      (await login.POST(new Request('http://0.0.0.0:3000/api/chatgpt-plan/auth/login', options)))
        .status,
    ).toBe(200);
    expect(session.begin).toHaveBeenCalledWith(undefined, 'http://127.0.0.1:4100/auth/callback');
    expect((await login.POST(new Request('http://0.0.0.0:3000', jsonPost))).status).toBe(503);
  });

  it('accepts a local Host with the explicit default HTTP port', async () => {
    session.begin.mockResolvedValue({ authorizationUrl: 'https://auth.openai.com/example' });
    const headers = { ...jsonPost.headers, host: 'localhost:80' };
    expect((await login.POST(new Request(url, { ...jsonPost, headers }))).status).toBe(200);
    expect(session.begin).toHaveBeenCalledWith(undefined, 'http://127.0.0.1/auth/callback');
  });

  it('refuses a public proxy or cross-site browser before it can enqueue plan work', () => {
    const origins: Record<string, string>[] = [
      { host: 'classroom.example' },
      { host: 'localhost:3131', 'x-forwarded-host': 'classroom.example' },
      { host: 'localhost:3131', origin: 'http://localhost:9999' },
    ];
    for (const headers of origins) {
      const req = new NextRequest(url + '/api/generation-runs', {
        method: 'POST',
        headers,
      });
      expect(proxy(req).status).toBe(403);
    }
    const local = proxy(new NextRequest(url + '/api/health'));
    expect(local.headers.get('x-middleware-next')).toBe('1');
  });
});
