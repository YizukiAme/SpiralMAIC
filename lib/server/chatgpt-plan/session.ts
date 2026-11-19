import 'server-only';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  authorizationURL,
  DIRECT_SCOPE,
  DYNAMIC_CLIENT,
  PERMISSION_REQUIRED,
  PlanOAuth,
  PlanOAuthError,
} from './oauth';
import { ISSUER, PlanStore, type PlanRegistration, type StoredPlanSession } from './storage';

interface Attempt {
  state: string;
  nonce: string;
  verifier: string;
  clientId: string;
  redirectUri: string;
  accountId?: string;
  expiresAt: number;
  claimed: boolean;
  controller: AbortController;
}

export interface ChatGPTPlanStatus {
  connected: boolean;
  email?: string;
  activeAccountId?: string;
  accounts: { id: string; label: string }[];
  planPermission?: 'required';
  verificationPending?: true;
}
export type ChatGPTPlanLoginStatus = {
  status: 'idle' | 'pending' | 'complete' | 'failed';
  error?: string;
  reason?: 'plan_permission_required' | 'temporarily_unavailable';
  accountId?: string;
};
const CHANGED = 'The selected ChatGPT session changed. Select the account again.';
const NO_SESSION = 'Sign in to ChatGPT to use your plan.';
const BAD_CALLBACK = 'The ChatGPT sign-in callback did not match the pending request.';

function selected(session: StoredPlanSession | undefined) {
  return session?.accounts.find((account) => account.id === session.selectedId);
}

function needsConsent(account?: PlanRegistration): boolean {
  const credentials = account?.credentials;
  return (
    credentials !== undefined &&
    credentials.verifyAt === undefined &&
    !credentials.scopes.includes(DIRECT_SCOPE)
  );
}

function checkRedirectUri(value: string): void {
  try {
    const url = new URL(value);
    if (
      url.protocol === 'http:' &&
      url.hostname === '127.0.0.1' &&
      value === url.origin + '/auth/callback'
    )
      return;
  } catch {
    // URL parsing errors may include the input.
  }
  throw new PlanOAuthError('ChatGPT sign-in requires the local HTTP callback on 127.0.0.1.');
}

function randomValue() {
  return randomBytes(32).toString('base64url');
}

export class ChatGPTPlanSession {
  private readonly store: PlanStore;
  private readonly oauth: PlanOAuth;
  private readonly now: () => number;
  private pending?: Attempt;
  private result: ChatGPTPlanLoginStatus = { status: 'idle' };
  private leases = new AbortController();
  private generation = 0;
  private tail: Promise<void> = Promise.resolve();
  private signingOut?: Promise<{ revoked: boolean }>;
  private signedOut = false;

  constructor(options: { baseDir: string; request?: typeof fetch; now?: () => number }) {
    this.store = new PlanStore(options.baseDir);
    this.now = options.now ?? Date.now;
    this.oauth = new PlanOAuth(options.request ?? fetch, this.now);
  }

  private exclusive<T>(operation: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private invalidateLeases(): void {
    this.leases.abort();
    this.leases = new AbortController();
    this.generation++;
  }

  private checkExpiry(): void {
    if (this.pending && this.now() >= this.pending.expiresAt) {
      this.cancel();
      this.result = { status: 'failed', error: 'ChatGPT sign-in expired. Start again.' };
    }
  }

  async status(): Promise<ChatGPTPlanStatus> {
    const session = this.store.read();
    const account = selected(session);
    const signedIn = Boolean(account?.credentials && !this.signedOut);
    return {
      connected:
        signedIn &&
        !needsConsent(account) &&
        Boolean(
          account?.credentials?.refreshToken || (account?.credentials?.expiresAt ?? 0) > this.now(),
        ),
      ...(signedIn ? { activeAccountId: account?.id, email: account?.email } : {}),
      ...(signedIn && needsConsent(account) ? { planPermission: 'required' as const } : {}),
      ...(signedIn && account?.credentials?.verifyAt !== undefined
        ? { verificationPending: true as const }
        : {}),
      accounts: (session?.accounts ?? []).map((entry, index) => ({
        id: entry.id,
        label: (entry.email ?? 'ChatGPT') + ' · #' + (index + 1),
      })),
    };
  }

  async begin(
    accountId: string | undefined,
    redirectUri: string,
  ): Promise<{ authorizationUrl: string }> {
    checkRedirectUri(redirectUri);
    if (this.signingOut) throw new Error('ChatGPT is signing out. Try again when it finishes.');
    let session = this.store.read();
    if (!session) {
      session = { version: 1, hostId: 'urn:uuid:' + randomUUID(), accounts: [] };
      this.store.save(session);
    }
    const account =
      accountId === undefined
        ? (selected(session) ?? session.accounts.at(-1))
        : session.accounts.find((entry) => entry.id === accountId);
    if (accountId !== undefined && accountId !== 'new' && !account) throw new Error(CHANGED);
    const clientId = account?.clientId ?? DYNAMIC_CLIENT;
    this.cancel();
    const attempt: Attempt = {
      clientId,
      redirectUri,
      accountId: account?.id,
      state: randomValue(),
      nonce: randomValue(),
      verifier: randomValue(),
      expiresAt: this.now() + 10 * 60_000,
      claimed: false,
      controller: new AbortController(),
    };
    this.pending = attempt;
    this.result = { status: 'pending' };
    return {
      authorizationUrl: authorizationURL(
        attempt,
        session.hostId,
        needsConsent(account),
        account?.email,
      ),
    };
  }

  poll(): ChatGPTPlanLoginStatus {
    this.checkExpiry();
    return { ...this.result };
  }

  cancel(): void {
    this.pending?.controller.abort();
    this.pending = undefined;
    this.result = { status: 'idle' };
  }

  async complete(callback: URL): Promise<void> {
    this.checkExpiry();
    const attempt = this.pending;
    const params = callback.searchParams;
    if (
      !attempt ||
      attempt.claimed ||
      callback.origin + callback.pathname !== attempt.redirectUri ||
      callback.username ||
      callback.password ||
      callback.hash ||
      params.getAll('state').length !== 1 ||
      params.get('state') !== attempt.state
    ) {
      throw new PlanOAuthError(BAD_CALLBACK);
    }
    attempt.claimed = true;
    let clientId = attempt.clientId;
    try {
      if (params.has('error'))
        throw new PlanOAuthError('ChatGPT authorization was declined. You can sign in again.');
      const code = params.get('code');
      const issued = params.get('client_id');
      if (!code || params.getAll('code').length !== 1 || params.getAll('client_id').length > 1)
        throw new PlanOAuthError(BAD_CALLBACK);
      if (clientId === DYNAMIC_CLIENT) {
        if (!issued || !/^[!-~]+$/.test(issued) || issued === DYNAMIC_CLIENT)
          throw new PlanOAuthError(BAD_CALLBACK);
        clientId = issued;
      } else if (issued !== null && issued !== clientId) {
        throw new PlanOAuthError(BAD_CALLBACK);
      }
      if (!attempt.accountId) {
        // Registration issues a client before code exchange. A rejected/spent code or a
        // restart must still allow retrying this client, without activating its identity.
        await this.exclusive(() => {
          this.checkExpiry();
          const session = this.store.read();
          if (!session || this.pending !== attempt) throw new PlanOAuthError(CHANGED);
          if (session.accounts.some((entry) => entry.clientId === clientId)) {
            throw new PlanOAuthError(
              'This ChatGPT registration already exists. Select its saved account.',
            );
          }
          attempt.accountId = randomUUID();
          session.accounts.push({ id: attempt.accountId, clientId, issuer: ISSUER });
          this.store.save(session);
        });
      }
      const verified = await this.oauth.exchange(
        code,
        clientId,
        attempt,
        attempt.controller.signal,
      );
      await this.exclusive(() => {
        this.checkExpiry();
        if (this.pending !== attempt) throw new PlanOAuthError(CHANGED);
        const session = this.store.read();
        const account = session?.accounts.find((entry) => entry.id === attempt.accountId);
        if (
          !session ||
          !account ||
          account.clientId !== clientId ||
          (account.subject !== undefined && account.subject !== verified.subject)
        ) {
          throw new PlanOAuthError('The ChatGPT account does not match the selected registration.');
        }
        account.subject = verified.subject;
        account.email = verified.email;
        account.credentials = verified.credentials;
        const permissionRequired = needsConsent(account);
        // A newly verified identity without the direct grant is still a saved registration.
        // Keep an existing usable account active while the other registration needs consent.
        const activate =
          !permissionRequired ||
          !selected(session)?.credentials ||
          session.selectedId === account.id;
        if (activate) session.selectedId = account.id;
        this.store.save(session);
        if (activate) {
          this.signedOut = false;
          this.invalidateLeases();
        }
        if (permissionRequired) throw new PlanOAuthError(PERMISSION_REQUIRED, 'permission');
      });
      if (this.pending === attempt) this.result = { status: 'complete' };
    } catch (error) {
      const safe =
        error instanceof PlanOAuthError
          ? error
          : new PlanOAuthError('ChatGPT sign-in could not be completed.');
      if (this.pending === attempt) {
        this.result = {
          status: 'failed',
          error: safe.message,
          ...(safe.kind === 'permission'
            ? { reason: 'plan_permission_required', accountId: attempt.accountId }
            : {}),
          ...(safe.kind === 'temporary' ? { reason: 'temporarily_unavailable' } : {}),
        };
      }
      throw safe;
    } finally {
      if (this.pending === attempt) this.pending = undefined;
    }
  }

  async access(expectedAccountId?: string, forceRefresh = false, rejectedAccessToken?: string) {
    if (this.signedOut) throw new PlanOAuthError(NO_SESSION);
    const { signal } = this.leases;
    const generation = this.generation;
    return this.exclusive(async () => {
      if (signal.aborted || this.signedOut) throw new PlanOAuthError(CHANGED);
      const session = this.store.read();
      const account = selected(session);
      if (!session || !account?.subject || !account.credentials)
        throw new PlanOAuthError(NO_SESSION);
      if (expectedAccountId !== undefined && expectedAccountId !== account.id)
        throw new PlanOAuthError(CHANGED);
      if (needsConsent(account)) throw new PlanOAuthError(PERMISSION_REQUIRED, 'permission');
      const previous = account.credentials;
      // Another request may already have rotated the bearer rejected by this request's 401.
      const replaced =
        rejectedAccessToken !== undefined && rejectedAccessToken !== previous.accessToken;
      const force = forceRefresh && !replaced && generation === this.generation;
      const now = this.now();
      const renewAt = (previous.expiresAt ?? 0) - (replaced ? 0 : 60_000);
      try {
        if (previous.verifyAt === undefined && (force || now >= renewAt)) {
          if ((previous.earliestRefreshAt ?? 0) > now) {
            if (force || now >= (previous.expiresAt ?? 0))
              throw new PlanOAuthError(
                'ChatGPT cannot renew access yet. Try again shortly.',
                'temporary',
              );
          } else {
            // Finish rotation even during logout: its queued revocation needs the successor.
            account.credentials = await this.oauth.refresh(account.clientId, previous);
            // A temporary JWKS outage must never send an already-used refresh token again.
            this.store.save(session);
            this.generation++;
          }
        }
        if (account.credentials.verifyAt !== undefined) {
          await this.oauth.verifyRotation(account.clientId, account.subject, account.credentials);
          delete account.credentials.verifyAt;
          this.store.save(session);
        }
      } catch (error) {
        if (error instanceof PlanOAuthError && error.kind === 'grant') {
          this.signedOut = true;
          this.invalidateLeases();
          delete account.credentials;
          this.store.save(session);
        }
        throw error;
      }
      if (needsConsent(account)) {
        this.invalidateLeases();
        throw new PlanOAuthError(PERMISSION_REQUIRED, 'permission');
      }
      if (!account.credentials.accessToken || (account.credentials.expiresAt ?? 0) <= this.now()) {
        throw new PlanOAuthError('ChatGPT access needs renewal. Try again shortly.', 'temporary');
      }
      if (signal.aborted || this.signedOut) throw new PlanOAuthError(CHANGED);
      return { accessToken: account.credentials.accessToken, accountId: account.id, signal };
    });
  }

  logout(): Promise<{ revoked: boolean }> {
    if (this.signingOut) return this.signingOut;
    this.cancel();
    this.signedOut = true;
    this.invalidateLeases();
    this.signingOut = this.exclusive(async () => {
      const session = this.store.read();
      const account = selected(session);
      if (!session || !account?.credentials) return { revoked: true };
      const refresh = account.credentials.refreshToken;
      const revoked = refresh ? await this.oauth.revoke(account.clientId, refresh) : true;
      delete account.credentials;
      this.store.save(session);
      return { revoked };
    }).finally(() => {
      this.signingOut = undefined;
    });
    return this.signingOut;
  }
}

const runtimeKey = Symbol.for('spiralmaic.chatgpt-plan.session.v1');
export function getChatGPTPlanSession(): ChatGPTPlanSession {
  const runtime = globalThis as typeof globalThis & { [runtimeKey]?: ChatGPTPlanSession };
  return (runtime[runtimeKey] ??= new ChatGPTPlanSession({
    baseDir: join(process.cwd(), 'data', 'chatgpt-plan'),
  }));
}
