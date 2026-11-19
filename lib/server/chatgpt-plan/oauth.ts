import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { z } from 'zod';
import { readBoundedJson } from '../codex/bounded-json';
import { ISSUER, type PlanCredentials } from './storage';

export const DYNAMIC_CLIENT = 'dynamic_agent_client';
export const DIRECT_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = 'openid profile email offline_access resource.invoke ' + DIRECT_SCOPE;
const RESOURCE = 'https://api.openai.com/v1';
const GRANT_FAILURES = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
]);

export class PlanOAuthError extends Error {
  readonly statusCode: 401 | 403 | 503;
  constructor(
    message: string,
    readonly kind?: 'grant' | 'temporary' | 'permission',
  ) {
    super(message);
    this.statusCode = kind === 'temporary' ? 503 : kind === 'permission' ? 403 : 401;
  }
}
export const PERMISSION_REQUIRED =
  'Enable ChatGPT plan permission in Settings to use this registration.';
const BAD_IDENTITY = 'The ChatGPT identity could not be verified for the selected registration.';
const BAD_RESPONSE = 'OpenAI returned an incomplete ChatGPT authorization response.';
const TEMPORARY = 'The ChatGPT authorization service is unavailable. Try again later.';

interface Authorization {
  clientId: string;
  state: string;
  nonce: string;
  verifier: string;
  redirectUri: string;
}

export function authorizationURL(
  attempt: Authorization,
  hostId: string,
  needsConsent: boolean,
  verifiedEmail?: string,
): string {
  const url = new URL('/api/accounts/authorize', ISSUER);
  url.search = new URLSearchParams({
    client_id: attempt.clientId,
    ...(attempt.clientId === DYNAMIC_CLIENT ? { agent_name_hint: 'SpiralMAIC' } : {}),
    ...(attempt.clientId !== DYNAMIC_CLIENT && verifiedEmail ? { login_hint: verifiedEmail } : {}),
    ext_agent_host_id: hostId,
    response_type: 'code',
    redirect_uri: attempt.redirectUri,
    scope: SCOPES,
    resource: RESOURCE,
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
    ...(needsConsent ? { prompt: 'consent' } : {}),
  }).toString();
  // This URL passes through the settings UI; keep all tokens, including ID-token hints, server-side.
  return url.href;
}

const responseSchema = z.object({
  token_type: z.string().optional(),
  expires_in: z.number().int().positive().optional(),
  access_token: z.string().min(1).optional(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
  id_token: z.string().min(1).optional(),
  earliest_refresh_at: z.union([z.number(), z.string()]).optional(),
});
type TokenResponse = z.infer<typeof responseSchema>;
const errorSchema = z.object({
  error: z.union([z.string(), z.object({ code: z.string() })]).optional(),
  code: z.string().optional(),
});

function credentialsFromToken(
  token: TokenResponse,
  idToken: string,
  nonce: string,
  scopes: string[],
  now: number,
  refresh: boolean,
): PlanCredentials {
  const credentials = { idToken, nonce, scopes };
  const invalid = () => new PlanOAuthError(BAD_RESPONSE, refresh ? 'grant' : undefined);
  if (!token.access_token) {
    if (refresh || scopes.includes('offline_access') || scopes.includes(DIRECT_SCOPE))
      throw invalid();
    return credentials;
  }
  if (
    token.token_type?.toLowerCase() !== 'bearer' ||
    !token.expires_in ||
    ((refresh || scopes.includes('offline_access')) && !token.refresh_token)
  )
    throw invalid();
  const earliest = token.earliest_refresh_at;
  const earliestMs = typeof earliest === 'number' ? earliest * 1000 : Date.parse(earliest ?? '');
  return {
    ...credentials,
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: now + token.expires_in * 1000,
    ...(Number.isFinite(earliestMs) ? { earliestRefreshAt: earliestMs } : {}),
    ...(refresh && token.id_token ? { verifyAt: now } : {}),
  };
}

function trustedEndpoint(value: string): URL {
  const url = new URL(value);
  if (url.origin !== ISSUER || url.username || url.password || url.hash) throw new Error();
  return url;
}

export class PlanOAuth {
  private discovery?: ReturnType<PlanOAuth['discover']>;
  constructor(
    private readonly request: typeof fetch,
    private readonly now: () => number,
  ) {}

  private async discover() {
    const signal = AbortSignal.timeout(10_000);
    try {
      const response = await this.request(ISSUER + '/.well-known/openid-configuration', {
        signal,
        redirect: 'error',
        cache: 'no-store',
      });
      const json = await readBoundedJson(response, signal);
      if (!response.ok || !json.ok) throw new Error();
      const metadata = z
        .object({
          issuer: z.literal(ISSUER),
          jwks_uri: z.string(),
          revocation_endpoint: z.string(),
        })
        .parse(json.payload);
      return {
        keys: createRemoteJWKSet(trustedEndpoint(metadata.jwks_uri), {
          [customFetch]: this.request,
        }),
        revocation: trustedEndpoint(metadata.revocation_endpoint),
      };
    } catch {
      throw new PlanOAuthError(TEMPORARY, 'temporary');
    }
  }

  private metadata() {
    this.discovery ??= this.discover().catch((error) => {
      this.discovery = undefined;
      throw error;
    });
    return this.discovery;
  }

  private async token(
    fields: Record<string, string>,
    attemptSignal?: AbortSignal,
  ): Promise<TokenResponse> {
    const timeout = AbortSignal.timeout(15_000);
    const signal = attemptSignal ? AbortSignal.any([timeout, attemptSignal]) : timeout;
    let response: Response;
    let json: Awaited<ReturnType<typeof readBoundedJson>>;
    try {
      response = await this.request(ISSUER + '/api/accounts/oauth/token', {
        method: 'POST',
        body: new URLSearchParams({ ...fields, resource: RESOURCE }),
        signal,
        cache: 'no-store',
        redirect: 'error',
      });
      json = await readBoundedJson(response, signal);
    } catch {
      throw new PlanOAuthError(TEMPORARY, 'temporary');
    }
    if (response.status !== 200) {
      if (response.status >= 500 || response.status === 429)
        throw new PlanOAuthError(TEMPORARY, 'temporary');
      const failure = errorSchema.safeParse(json.ok ? json.payload : undefined);
      const error = failure.data?.error;
      const code = (typeof error === 'string' ? error : error?.code) ?? failure.data?.code;
      if (code && GRANT_FAILURES.has(code)) {
        throw new PlanOAuthError('The ChatGPT grant is no longer usable. Sign in again.', 'grant');
      }
      if (code === 'invalid_client')
        throw new PlanOAuthError('OpenAI rejected this ChatGPT client registration.');
      throw new PlanOAuthError('OpenAI declined the ChatGPT authorization request.');
    }
    const result = responseSchema.safeParse(json.ok ? json.payload : undefined);
    if (!result.success)
      throw new PlanOAuthError(
        BAD_RESPONSE,
        fields.grant_type === 'refresh_token' ? 'grant' : undefined,
      );
    return result.data;
  }

  private async identity(idToken: string, clientId: string, nonce: string, receivedAt?: number) {
    const { keys } = await this.metadata();
    try {
      const { payload } = await jwtVerify(
        idToken,
        async (header, value) => {
          try {
            return await keys(header, value);
          } catch {
            // A missing signing key or a JWKS outage is distinct from a bad signature.
            this.discovery = undefined;
            throw new PlanOAuthError(
              'ChatGPT identity verification is temporarily unavailable. Try again shortly.',
              'temporary',
            );
          }
        },
        {
          issuer: ISSUER,
          audience: clientId,
          algorithms: ['RS256'],
          requiredClaims: ['sub', 'exp', 'iat'],
          clockTolerance: 5,
          currentDate: new Date(receivedAt ?? this.now()),
        },
      );
      if (typeof payload.sub !== 'string' || !payload.sub.trim()) throw new Error();
      if ((receivedAt === undefined || payload.nonce !== undefined) && payload.nonce !== nonce)
        throw new Error();
      if (
        (payload.azp !== undefined || (Array.isArray(payload.aud) && payload.aud.length > 1)) &&
        payload.azp !== clientId
      ) {
        throw new Error();
      }
      return {
        subject: payload.sub,
        email:
          payload.email_verified === true &&
          typeof payload.email === 'string' &&
          payload.email.trim()
            ? payload.email
            : undefined,
      };
    } catch (error) {
      if (error instanceof PlanOAuthError) throw error;
      throw new PlanOAuthError(BAD_IDENTITY, receivedAt === undefined ? undefined : 'grant');
    }
  }

  async exchange(code: string, clientId: string, attempt: Authorization, signal: AbortSignal) {
    const token = await this.token(
      {
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        code_verifier: attempt.verifier,
        redirect_uri: attempt.redirectUri,
      },
      signal,
    );
    if (!token.id_token || token.scope === undefined) throw new PlanOAuthError(BAD_RESPONSE);
    const identity = await this.identity(token.id_token, clientId, attempt.nonce);
    const scopes = token.scope.split(/\s+/).filter(Boolean);
    return {
      ...identity,
      credentials: credentialsFromToken(
        token,
        token.id_token,
        attempt.nonce,
        scopes,
        this.now(),
        false,
      ),
    };
  }

  async refresh(clientId: string, previous: PlanCredentials): Promise<PlanCredentials> {
    if (!previous.refreshToken)
      throw new PlanOAuthError('Sign in to ChatGPT again to renew access.', 'grant');
    const token = await this.token({
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: previous.refreshToken,
    });
    const scopes =
      token.scope === undefined ? previous.scopes : token.scope.split(/\s+/).filter(Boolean);
    return credentialsFromToken(
      token,
      token.id_token ?? previous.idToken,
      previous.nonce,
      scopes,
      this.now(),
      true,
    );
  }

  async verifyRotation(clientId: string, subject: string, credentials: PlanCredentials) {
    const identity = await this.identity(
      credentials.idToken,
      clientId,
      credentials.nonce,
      credentials.verifyAt,
    );
    if (identity.subject !== subject) throw new PlanOAuthError(BAD_IDENTITY, 'grant');
  }

  async revoke(clientId: string, refreshToken: string): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await delay(200);
      try {
        const { revocation } = await this.metadata();
        const response = await this.request(revocation, {
          method: 'POST',
          redirect: 'error',
          cache: 'no-store',
          signal: AbortSignal.timeout(8_000),
          body: new URLSearchParams({
            token: refreshToken,
            token_type_hint: 'refresh_token',
            client_id: clientId,
          }),
        });
        await response.body?.cancel();
        if (response.status === 200) return true;
        if (response.status < 500 && response.status !== 429) return false;
      } catch {
        // A network error leaves revocation unconfirmed; retry once while the token is available.
      }
    }
    return false;
  }
}
