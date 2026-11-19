import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatGPTPlanSession } from '@/lib/server/chatgpt-plan/session';
import { requestPlanEndpoint } from '@/lib/server/chatgpt-plan/transport';

const issuer = 'https://auth.openai.com';
const grant = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
let keys: Awaited<ReturnType<typeof generateKeyPair>>;
let otherKeys: Awaited<ReturnType<typeof generateKeyPair>>;
let baseDir: string;
let now: number;

beforeAll(async () => {
  [keys, otherKeys] = await Promise.all([generateKeyPair('RS256'), generateKeyPair('RS256')]);
});
beforeEach(async () => {
  baseDir = await mkdtemp(join(tmpdir(), 'spiralmaic-plan-'));
  now = Date.now();
});

let sessions: ChatGPTPlanSession[] = [];
afterEach(async () => {
  for (const session of sessions) session.cancel();
  sessions = [];
  await rm(baseDir, { recursive: true, force: true });
});

function fixture() {
  let clientId = 'oaiapp_first';
  let subject = 'subject-1';
  let scope = grant;
  let nonce = '';
  let changes: JWTPayload = {};
  let invalidSignature = false;
  let keysAvailable = true;
  let tokenFields: Record<string, unknown> = {};
  let exchangeHook: (() => Promise<void>) | undefined;
  let tokenError: { status: number; code: string } | undefined;
  let rotated = 0;
  let revocationStatuses = [200];
  let refreshHook: (() => Promise<void>) | undefined;
  const requests: URLSearchParams[] = [];
  const revocations: URLSearchParams[] = [];

  const request: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    expect(url.origin).toBe(issuer);
    if (url.pathname === '/.well-known/openid-configuration') {
      return Response.json({
        issuer,
        jwks_uri: issuer + '/.well-known/jwks.json',
        revocation_endpoint: issuer + '/discovered/revoke',
      });
    }
    if (url.pathname === '/.well-known/jwks.json') {
      if (!keysAvailable) return new Response(null, { status: 503 });
      return Response.json({
        keys: [{ ...(await exportJWK(keys.publicKey)), kid: 'primary', alg: 'RS256' }],
      });
    }
    const body = new URLSearchParams(String(init?.body));
    if (url.pathname === '/discovered/revoke') {
      revocations.push(body);
      return new Response(null, { status: revocationStatuses.shift() ?? 200 });
    }
    expect(url.pathname).toBe('/api/accounts/oauth/token');
    requests.push(body);
    if (body.get('grant_type') === 'refresh_token') await refreshHook?.();
    else await exchangeHook?.();
    if (tokenError) return Response.json({ error: tokenError.code }, { status: tokenError.status });
    const instant = Math.floor(now / 1000);
    const idToken = await new SignJWT({
      iss: issuer,
      aud: clientId,
      sub: subject,
      nonce,
      iat: instant,
      exp: instant + 600,
      email: 'learner@example.org',
      email_verified: true,
      ...changes,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'primary' })
      .sign(invalidSignature ? otherKeys.privateKey : keys.privateKey);
    rotated++;
    return Response.json({
      token_type: 'Bearer',
      access_token: 'access-' + rotated,
      refresh_token: 'refresh-' + rotated,
      id_token: idToken,
      expires_in: 3600,
      scope,
      ...tokenFields,
    });
  };

  function restart() {
    const session = new ChatGPTPlanSession({ baseDir, request, now: () => now });
    sessions.push(session);
    return session;
  }
  async function start(session: ChatGPTPlanSession, id?: string) {
    const { authorizationUrl } = await session.begin(id, 'http://127.0.0.1:43123/auth/callback');
    const authorization = new URL(authorizationUrl);
    nonce = authorization.searchParams.get('nonce')!;
    const callback = new URL(authorization.searchParams.get('redirect_uri')!);
    callback.searchParams.set('code', 'one-time-code');
    callback.searchParams.set('state', authorization.searchParams.get('state')!);
    if (authorization.searchParams.get('client_id') === 'dynamic_agent_client') {
      callback.searchParams.set('client_id', clientId);
    }
    return { authorization, callback };
  }
  async function signIn(session: ChatGPTPlanSession, id?: string) {
    const { callback } = await start(session, id);
    await session.complete(callback);
    return session.status();
  }
  return {
    session: restart(),
    restart,
    start,
    signIn,
    requests,
    revocations,
    setClient: (value: string) => {
      clientId = value;
    },
    setSubject: (value: string) => {
      subject = value;
    },
    setScope: (value: string) => {
      scope = value;
    },
    setClaims: (value: JWTPayload) => {
      changes = value;
    },
    setTokenFields: (values: Record<string, unknown>) => {
      tokenFields = values;
    },
    setKeysAvailable: (value: boolean) => {
      keysAvailable = value;
    },
    onExchange: (hook: () => Promise<void>) => {
      exchangeHook = hook;
    },
    badSignature: () => {
      invalidSignature = true;
    },
    failToken: (value?: typeof tokenError) => {
      tokenError = value;
    },
    revokeStatuses: (values: number[]) => {
      revocationStatuses = values;
    },
    onRefresh: (hook: () => Promise<void>) => {
      refreshHook = hook;
    },
  };
}

describe('ChatGPT plan local session', () => {
  it('persists the host before opening the browser and uses the issued client and exact PKCE callback in the exchange', async () => {
    const f = fixture();
    const { authorization, callback } = await f.start(f.session);
    expect(authorization.origin + authorization.pathname).toBe(issuer + '/api/accounts/authorize');
    expect(Object.fromEntries(authorization.searchParams)).toMatchObject({
      response_type: 'code',
      scope: grant,
      resource: 'https://api.openai.com/v1',
      client_id: 'dynamic_agent_client',
      agent_name_hint: 'SpiralMAIC',
      code_challenge_method: 'S256',
    });
    expect(authorization.searchParams.has('login_hint')).toBe(false);
    const host = authorization.searchParams.get('ext_agent_host_id')!;
    expect(host).toMatch(/^urn:uuid:[a-f0-9-]+$/);
    expect(callback.hostname).toBe('127.0.0.1');
    expect(callback.pathname).toBe('/auth/callback');
    expect(callback.port).toBeTruthy();
    const file = join(baseDir, 'auth', 'session.json');
    expect(await readFile(file, 'utf8')).toContain(host);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(baseDir, 'auth'))).mode & 0o777).toBe(0o700);
    expect(await f.session.poll()).toEqual({ status: 'pending' });
    await f.session.complete(callback);
    await expect(f.session.complete(callback)).rejects.toThrow();
    expect(f.requests).toHaveLength(1);
    const form = f.requests[0];
    expect(Object.fromEntries(form)).toMatchObject({
      grant_type: 'authorization_code',
      client_id: 'oaiapp_first',
      code: 'one-time-code',
      redirect_uri: authorization.searchParams.get('redirect_uri'),
      resource: 'https://api.openai.com/v1',
    });
    expect(form.has('client_secret')).toBe(false);
    expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(
      authorization.searchParams.get('code_challenge'),
    );
    expect(await f.session.poll()).toEqual({ status: 'complete' });
    const restarted = f.restart();
    const status = await restarted.status();
    expect(status).toMatchObject({ connected: true, email: 'learner@example.org' });
    expect(await restarted.access()).toMatchObject({
      accountId: status.activeAccountId,
      accessToken: 'access-1',
    });
    expect(JSON.stringify(status)).not.toMatch(/access-1|refresh-1|eyJ|oaiapp_first/);
    const next = (await f.start(restarted)).authorization.searchParams;
    expect(next.get('client_id')).toBe('oaiapp_first');
    expect(next.get('login_hint')).toBe('learner@example.org');
    expect(next.get('ext_agent_host_id')).toBe(host);
    expect(next.has('id_token_hint') || next.has('agent_name_hint') || next.has('prompt')).toBe(
      false,
    );
    for (const key of ['code_challenge', 'state', 'nonce'])
      expect(next.get(key)).not.toBe(authorization.searchParams.get(key));
  });

  it('exchanges only a valid one-time callback with the issued client', async () => {
    const f = fixture();
    const { callback } = await f.start(f.session);
    const badState = new URL(callback);
    badState.searchParams.set('state', 'wrong');
    await expect(f.session.complete(badState)).rejects.toThrow();
    expect(f.requests).toHaveLength(0);
    callback.searchParams.delete('client_id');
    await expect(f.session.complete(callback)).rejects.toThrow();
    expect(f.requests).toHaveLength(0);
    expect(await f.session.poll()).toMatchObject({ status: 'failed' });
    const denied = (await f.start(f.session)).callback;
    denied.searchParams.set('error', 'access_denied');
    await expect(f.session.complete(denied)).rejects.toThrow();
    expect(f.requests).toHaveLength(0);
  });

  it.each(['nonce', 'audience', 'issuer', 'expiration', 'subject', 'signature'])(
    'rejects an invalid %s without publishing credentials',
    async (field) => {
      const f = fixture();
      const { callback } = await f.start(f.session);
      if (field === 'signature') f.badSignature();
      if (field === 'nonce') f.setClaims({ nonce: 'wrong' });
      if (field === 'audience') f.setClaims({ aud: 'oaiapp_another' });
      if (field === 'issuer') f.setClaims({ iss: 'https://another.example' });
      if (field === 'expiration') f.setClaims({ exp: Math.floor(now / 1000) - 30 });
      if (field === 'subject') f.setClaims({ sub: '' });
      await expect(f.session.complete(callback)).rejects.toThrow();
      expect(await f.session.status()).toMatchObject({ connected: false });
      await expect(f.session.access()).rejects.toThrow();
    },
  );

  it('keeps same-email registrations distinct and leaves the active lease usable until a verified switch', async () => {
    const f = fixture();
    const first = await f.signIn(f.session);
    const lease = await f.session.access(first.activeAccountId);
    const mismatch = (await f.start(f.session, first.activeAccountId)).callback;
    mismatch.searchParams.set('client_id', 'oaiapp_another');
    await expect(f.session.complete(mismatch)).rejects.toThrow();
    expect(f.requests).toHaveLength(1);
    f.setSubject('wrong-subject');
    await expect(
      f.session.complete((await f.start(f.session, first.activeAccountId)).callback),
    ).rejects.toThrow();
    expect(lease.signal.aborted).toBe(false);
    f.setSubject('subject-1');
    f.setClient('oaiapp_second');
    const second = await f.signIn(f.session, 'new');
    expect(lease.signal.aborted).toBe(true);
    expect(second.activeAccountId).not.toBe(first.activeAccountId);
    expect(new Set(second.accounts?.map((account) => account.label)).size).toBe(2);
    await expect(f.session.access(first.activeAccountId)).rejects.toThrow();
    expect(
      (await f.start(f.session, first.activeAccountId)).authorization.searchParams.get('client_id'),
    ).toBe('oaiapp_first');
  });

  it('omits the email hint when the selected registration has no verified email', async () => {
    const f = fixture();
    const first = await f.signIn(f.session);
    f.setClient('oaiapp_second');
    f.setClaims({ email: 'unverified@example.org', email_verified: false });
    const added = await f.start(f.session, 'new');
    expect(added.authorization.searchParams.has('login_hint')).toBe(false);
    await f.session.complete(added.callback);
    expect((await f.start(f.session)).authorization.searchParams.has('login_hint')).toBe(false);
    expect(
      (await f.start(f.session, first.activeAccountId)).authorization.searchParams.get(
        'login_hint',
      ),
    ).toBe('learner@example.org');
  });

  it('retains verified sign-in without a direct grant and explicitly requests consent on recovery', async () => {
    const f = fixture();
    f.setScope('openid profile email');
    const cb = (await f.start(f.session)).callback;
    cb.searchParams.set('scope', grant);
    await expect(f.session.complete(cb)).rejects.toThrow(/permission/i);
    const status = await f.session.status();
    expect(status).toMatchObject({ connected: false, planPermission: 'required' });
    expect(status.accounts).toHaveLength(1);
    await expect(f.session.access()).rejects.toMatchObject({ statusCode: 403, kind: 'permission' });
    const reauth = await f.start(f.session);
    expect(reauth.authorization.searchParams.get('client_id')).toBe('oaiapp_first');
    expect(reauth.authorization.searchParams.get('prompt')).toBe('consent');
    f.setScope(grant);
    await f.session.complete(reauth.callback);
    expect((await f.session.status()).connected).toBe(true);
  });

  it('serializes renewal, saves the rotated tokens across restarts, and revokes the latest refresh token', async () => {
    const f = fixture();
    const first = await f.signIn(f.session);
    const original = await f.session.access();
    now += 3_599_000;
    const leases = await Promise.all([f.session.access(), f.session.access(), f.session.access()]);
    expect(leases.map((lease) => lease.accessToken)).toEqual(['access-2', 'access-2', 'access-2']);
    expect(f.requests).toHaveLength(2);
    expect(Object.fromEntries(f.requests[1])).toEqual({
      grant_type: 'refresh_token',
      client_id: 'oaiapp_first',
      refresh_token: 'refresh-1',
      resource: 'https://api.openai.com/v1',
    });
    expect(original.signal.aborted).toBe(false);
    const reloaded = f.restart();
    const current = await reloaded.access(first.activeAccountId);
    expect(current.accessToken).toBe('access-2');
    f.revokeStatuses([503, 200]);
    const logout = reloaded.logout();
    expect(current.signal.aborted).toBe(true);
    expect(await logout).toEqual({ revoked: true });
    expect(f.revocations.map((form) => Object.fromEntries(form))).toEqual(
      Array(2).fill({
        token: 'refresh-2',
        token_type_hint: 'refresh_token',
        client_id: 'oaiapp_first',
      }),
    );
    expect(await readFile(join(baseDir, 'auth', 'session.json'), 'utf8')).not.toMatch(
      /access-2|refresh-2|eyJ/,
    );
    expect((await f.start(f.restart())).authorization.searchParams.get('client_id')).toBe(
      'oaiapp_first',
    );
  });

  it('keeps grants on transient refresh errors and clears only unusable tokens on a terminal refresh error', async () => {
    const f = fixture();
    await f.signIn(f.session);
    const original = await f.session.access();
    now += 3_599_000;
    f.failToken({ status: 503, code: 'temporarily_unavailable' });
    await expect(f.session.access()).rejects.toThrow();
    expect(original.signal.aborted).toBe(false);
    expect((await f.session.status()).connected).toBe(true);
    f.failToken({ status: 400, code: 'refresh_token_reused' });
    await expect(f.session.access()).rejects.toMatchObject({ statusCode: 401, kind: 'grant' });
    expect(original.signal.aborted).toBe(true);
    expect((await f.session.status()).connected).toBe(false);
    expect((await f.start(f.session)).authorization.searchParams.get('client_id')).toBe(
      'oaiapp_first',
    );
  });
  it('resumes an issued registration after a failed code exchange and process restart', async () => {
    const f = fixture();
    const attempt = await f.start(f.session);
    f.failToken({ status: 400, code: 'invalid_grant' });
    await expect(f.session.complete(attempt.callback)).rejects.toThrow();
    const restarted = f.restart();
    expect((await restarted.status()).connected).toBe(false);
    const retry = await f.start(restarted);
    expect(retry.authorization.searchParams.get('client_id')).toBe('oaiapp_first');
    expect(retry.authorization.searchParams.get('state')).not.toBe(
      attempt.authorization.searchParams.get('state'),
    );
    f.failToken();
    await restarted.complete(retry.callback);
    expect((await restarted.status()).accounts).toHaveLength(1);
  });

  it('retains an identity-only response even when OpenAI omits API credentials', async () => {
    const f = fixture();
    f.setScope('openid email profile');
    f.setTokenFields({
      access_token: undefined,
      refresh_token: undefined,
      expires_in: undefined,
      token_type: undefined,
    });
    const cb = (await f.start(f.session)).callback;
    await expect(f.session.complete(cb)).rejects.toThrow(/permission/i);
    expect(await f.session.status()).toMatchObject({
      connected: false,
      planPermission: 'required',
      email: 'learner@example.org',
    });
  });

  it('revalidates a received rotation after a JWKS outage without sending the spent refresh token again', async () => {
    const f = fixture();
    await f.signIn(f.session);
    now += 3_599_000;
    const restarted = f.restart();
    f.setKeysAvailable(false);
    await expect(restarted.access()).rejects.toMatchObject({ statusCode: 503, kind: 'temporary' });
    expect(f.requests).toHaveLength(2);
    const afterOutage = f.restart();
    // Verification may resume after the ID token expires. It must have been valid upon receipt.
    now += 700_000;
    f.setKeysAvailable(true);
    const recovered = await afterOutage.access();
    expect(recovered.accessToken).toBe('access-2');
    expect(f.requests).toHaveLength(2);
    await afterOutage.logout();
    expect(f.revocations[0].get('token')).toBe('refresh-2');
  });

  it('respects the issuer’s earliest renewal time, including on a forced retry', async () => {
    const f = fixture();
    f.setTokenFields({ earliest_refresh_at: Math.ceil((now + 3_599_000) / 1000) });
    await f.signIn(f.session);
    now += 3_570_000;
    expect((await f.session.access()).accessToken).toBe('access-1');
    await expect(f.session.access(undefined, true)).rejects.toThrow(/refresh|renew/i);
    expect(f.requests).toHaveLength(1);
    now += 31_000;
    expect((await f.session.access()).accessToken).toBe('access-2');
  });

  it.each([false, true])(
    'retries staggered 401s with one rotated bearer (successor cooldown: %s)',
    async (cooldown) => {
      const f = fixture();
      await f.signIn(f.session);
      const initial = await f.session.access();
      if (cooldown) f.setTokenFields({ earliest_refresh_at: Math.ceil((now + 3_570_000) / 1000) });
      const delayed = Promise.withResolvers<void>();
      const bearers: string[] = [];
      const requests = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        const bearer = new Headers(init?.headers).get('authorization')!;
        bearers.push(bearer);
        if (bearer === 'Bearer access-1') {
          if (bearers.length === 2) await delayed.promise;
          return new Response(null, { status: 401 });
        }
        return new Response(null, { status: 200 });
      });
      try {
        const retry = () => requestPlanEndpoint(f.session, 'models', initial);
        const [first, second] = await Promise.all([retry().finally(delayed.resolve), retry()]);
        expect([first.response.status, second.response.status]).toEqual([200, 200]);
        expect(bearers).toEqual([
          'Bearer access-1',
          'Bearer access-1',
          'Bearer access-2',
          'Bearer access-2',
        ]);
        expect(
          f.requests.filter((form) => form.get('grant_type') === 'refresh_token'),
        ).toHaveLength(1);
      } finally {
        delayed.resolve();
        requests.mockRestore();
      }
    },
  );

  it('finishes an in-flight rotation before logout revokes its successor, even if revocation cannot be confirmed', async () => {
    const f = fixture();
    await f.signIn(f.session);
    const lease = await f.session.access();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    f.onRefresh(async () => {
      entered.resolve();
      await release.promise;
    });
    f.revokeStatuses([503, 503]);
    const refreshing = f.session.access(lease.accountId, true);
    await entered.promise;
    const logout = f.session.logout();
    expect(lease.signal.aborted).toBe(true);
    await expect(f.session.access()).rejects.toThrow();
    release.resolve();
    await expect(refreshing).rejects.toThrow();
    expect(await logout).toEqual({ revoked: false });
    expect(f.revocations.map((form) => form.get('token'))).toEqual(['refresh-2', 'refresh-2']);
    const saved = f.restart();
    expect((await saved.status()).connected).toBe(false);
    await expect(saved.access()).rejects.toThrow();
  });

  it('pins the callback to the exact loopback URI and rejects stale or cancelled exchanges', async () => {
    const f = fixture();
    await expect(
      f.session.begin(undefined, 'https://other.example/auth/callback'),
    ).rejects.toThrow();
    const attempt = await f.start(f.session);
    const wrongPort = new URL(attempt.callback);
    wrongPort.port = '31111';
    await expect(f.session.complete(wrongPort)).rejects.toThrow();
    now += 11 * 60_000;
    await expect(f.session.complete(attempt.callback)).rejects.toThrow();
    expect(f.requests).toHaveLength(0);
    const current = (await f.start(f.session)).callback;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    f.onExchange(async () => {
      entered.resolve();
      await release.promise;
    });
    const exchange = f.session.complete(current);
    await entered.promise;
    f.session.cancel();
    release.resolve();
    await expect(exchange).rejects.toThrow();
    expect((await f.session.status()).connected).toBe(false);
  });
  it('targets re-consent at the newly added registration while a different account stays active', async () => {
    const f = fixture();
    const active = await f.signIn(f.session);
    const lease = await f.session.access();
    f.setClient('oaiapp_no_consent');
    f.setScope('openid email');
    const add = await f.start(f.session, 'new');
    await expect(f.session.complete(add.callback)).rejects.toThrow(/permission/i);
    const status = await f.session.status();
    const added = status.accounts.find((account) => account.id !== active.activeAccountId)!;
    expect(status.activeAccountId).toBe(active.activeAccountId);
    expect(lease.signal.aborted).toBe(false);
    expect(await f.session.poll()).toMatchObject({
      status: 'failed',
      reason: 'plan_permission_required',
      accountId: added.id,
    });
    const retry = (await f.start(f.session, added.id)).authorization.searchParams;
    expect(retry.get('client_id')).toBe('oaiapp_no_consent');
    expect(retry.get('prompt')).toBe('consent');
  });
  it('rejects another process opening the same plan vault', async () => {
    const f = fixture();
    await f.start(f.session);
    const other = spawnSync(process.execPath, [
      '--import',
      'tsx',
      '-e',
      "const { PlanStore } = require('./lib/server/chatgpt-plan/storage.ts'); try { new PlanStore(process.argv[1]).read(); } catch { process.exitCode = 17; }",
      baseDir,
    ]);
    expect(other.status).toBe(17);
  });
});
