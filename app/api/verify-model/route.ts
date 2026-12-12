import { withAccessCode } from '@/lib/server/with-access-code';
import {
  retiredProviderFieldsResponse,
  hasRequestField,
} from '@/lib/server/retired-provider-fields';
import { planAuthRoute } from '@/lib/server/chatgpt-plan/http';
import { isSameOriginJsonRequest } from '@/lib/persistence/owner-claim-http';
import { requestProvidersAllowed } from '@/lib/server/model-config/runtime';
import { resolveNativeLanguageModel } from '@/lib/server/model-config/native-language';
import type { ResolvedModel } from '@/lib/server/resolve-model';
import { NextRequest } from 'next/server';
import { resolveRequestOwner } from '@/lib/server/identity/resolve';
import {
  attachOwnerCookies,
  invalidOwnerCredentialResponse,
} from '@/lib/server/identity/with-owner';
import { createLogger } from '@/lib/logger';
import { apiError, apiSuccess } from '@/lib/server/api-response';
import {
  savedLanguageModel,
  savedProviderRef,
  savedProviderResponse,
} from '@/lib/server/model-config/saved-provider';
import { callLLM } from '@/lib/ai/llm';
import { isUpstreamQuotaExhausted, upstreamHttpStatus } from '@/lib/server/llm-error-response';
import { ChatGPTPlanRequestError } from '@/lib/server/chatgpt-plan/transport';
import { PlanOAuthError } from '@/lib/server/chatgpt-plan/oauth';
import { CHATGPT_PLAN_LIMIT, CHATGPT_PLAN_USAGE_URL } from '@/lib/ai/chatgpt-plan';
const log = createLogger('Verify Model');

type SafeCodexStatus = 401 | 403 | 429;

function getSafeCodexStatus(error: unknown): SafeCodexStatus | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const record = error as { statusCode?: unknown; upstreamStatus?: unknown; code?: unknown };
  for (const status of [record.statusCode, record.upstreamStatus]) {
    if (status === 401 || status === 403 || status === 429) return status;
  }
  if (
    record.code === 'CREDENTIALS_MISSING' ||
    record.code === 'SIGNED_OUT' ||
    record.code === 'INVALID_GRANT' ||
    record.code === 'REFRESH_REJECTED'
  ) {
    return 401;
  }
  return undefined;
}

function planErrorResponse(error: unknown) {
  const status = upstreamHttpStatus(error);
  if (status === 429) {
    const exhausted = isUpstreamQuotaExhausted(error);
    return apiError(
      'RATE_LIMITED',
      429,
      exhausted
        ? `ChatGPT plan limit reached. Manage usage at ${CHATGPT_PLAN_USAGE_URL}`
        : 'ChatGPT is receiving too many requests. Try again later.',
      undefined,
      exhausted ? CHATGPT_PLAN_LIMIT : 'rate_limited',
    );
  }
  if (status === 403)
    return apiError(
      'INVALID_REQUEST',
      403,
      'ChatGPT plan access is restricted for this account or workspace.',
    );
  if (status === 503)
    return apiError(
      'UPSTREAM_ERROR',
      503,
      'ChatGPT plan usage is temporarily unavailable. Try again later.',
    );
  if (status === 401)
    return apiError('UNAUTHENTICATED', 401, 'Reconnect your ChatGPT account in Model Services.');
  if (status === 400 || status === 404)
    return apiError(
      'INVALID_REQUEST',
      status,
      'This request or model is unavailable for the ChatGPT plan.',
    );
  return apiError('UPSTREAM_ERROR', 502, 'Could not verify this ChatGPT plan model.');
}

function codexErrorResponse(error: unknown) {
  const status = getSafeCodexStatus(error) ?? 500;
  if (status === 401) {
    return apiError('INVALID_REQUEST', status, 'ChatGPT sign-in is required');
  }
  if (status === 403) {
    return apiError('INVALID_REQUEST', status, 'This ChatGPT workspace does not have Codex access');
  }
  if (status === 429) {
    return apiError('RATE_LIMITED', status, 'ChatGPT plan quota or rate limit reached');
  }
  return apiError('UPSTREAM_ERROR', status, 'Codex connection failed');
}

async function probe(languageModel: ResolvedModel['model']) {
  // Send a minimal test message. Use the unified wrapper so compatible
  // providers can receive provider-specific request options.
  const { text } = await callLLM(
    {
      model: languageModel,
      prompt: 'Say "OK" if you can hear me.',
      maxOutputTokens: 64,
    },
    'verify-model',
    undefined,
    // Probe the exact model the user typed in — a fallback would report a
    // dead or mis-keyed model as healthy. The shared layer disables the
    // fallback for the 'verify-model' source automatically.
    { mode: 'disabled', enabled: false },
  );

  return apiSuccess({
    message: 'Connection successful',
    response: text,
  });
}

// A connected account can be checked before the user assigns it to a slot.
async function verifyPersonalAccount(req: NextRequest, account: unknown, modelId: unknown) {
  if (
    (account !== 'openai-codex' && account !== 'chatgpt-plan') ||
    typeof modelId !== 'string' ||
    !modelId.trim()
  )
    return apiError('INVALID_REQUEST', 400, 'Invalid account or model');
  if (!requestProvidersAllowed() || !isSameOriginJsonRequest(req))
    return apiError('PROVIDER_DISABLED', 403, 'Personal account verification is unavailable');
  const connectionParams = {
    providerId: account,
    modelId,
    serverManaged: false,
    ...(req.headers.get('x-service-tier') === 'priority'
      ? { serviceTier: 'priority' as const }
      : {}),
  };
  async function check() {
    try {
      const connection = await resolveNativeLanguageModel(connectionParams);
      if (!connection) return apiError('INVALID_REQUEST', 400, 'Invalid account');
      return await probe(connection.model);
    } catch (error) {
      return account === 'chatgpt-plan' ? planErrorResponse(error) : codexErrorResponse(error);
    }
  }
  return account === 'chatgpt-plan' ? planAuthRoute(req, check) : check();
}

async function POSTHandler(req: NextRequest) {
  const owner = await resolveRequestOwner(req);
  if (!owner.ok) return invalidOwnerCredentialResponse();
  return attachOwnerCookies(await verify(req), owner.setCookies);
}

async function verify(req: NextRequest) {
  let model: string | undefined;
  let providerId: string | undefined;
  try {
    const body = await req.json();
    const retired = retiredProviderFieldsResponse(body, [
      'apiKey',
      'baseUrl',
      'providerType',
      ...(!hasRequestField(body?.provider) ? ['model'] : []),
    ]);
    if (retired) return retired;
    if (body?.account !== undefined) {
      if (body.provider !== undefined || body.model !== undefined)
        return apiError('INVALID_REQUEST', 400, 'Choose one provider or account');
      return verifyPersonalAccount(req, body.account, body.modelId);
    }
    model = body?.model;

    if (typeof model !== 'string' || !model.trim()) {
      return apiError('MISSING_REQUIRED_FIELD', 400, 'Model name is required');
    }

    // The settings test a saved provider by its id (`provider`, with `model`
    // its model id): the server's configuration supplies key and endpoint.
    let languageModel;
    let savedRef: string | undefined;
    try {
      savedRef = savedProviderRef(body.provider, model);
      if (savedRef) {
        const resolved = await savedLanguageModel(req, savedRef);
        languageModel = resolved.model;
        providerId = resolved.providerId;
      }
    } catch (error) {
      if (error instanceof ChatGPTPlanRequestError || error instanceof PlanOAuthError)
        return planErrorResponse(error);
      const refused = savedProviderResponse(error, 'language model');
      if (refused) return refused;
      return apiError('INVALID_REQUEST', 401, 'Could not load the saved provider');
    }
    if (!savedRef || !languageModel) {
      return apiError('INVALID_REQUEST', 400, 'Invalid provider id');
    }
    model = savedRef;

    return await probe(languageModel);
  } catch (error) {
    if (providerId === 'chatgpt-plan' || model?.startsWith('chatgpt-plan:'))
      return planErrorResponse(error);
    if (providerId === 'openai-codex' || model?.startsWith('openai-codex:'))
      return codexErrorResponse(error);
    log.error(`Model verification failed [model="${model ?? 'unknown'}"]:`, error);

    // Classify by the provider's HTTP status only. Error messages can carry the
    // provider's response body or transport detail, so they are logged above
    // and never returned.
    const status = upstreamHttpStatus(error);
    let errorMessage: string;
    if (status === 401 || status === 403) {
      errorMessage = 'API key is invalid or expired';
    } else if (status === 404) {
      errorMessage = 'Model not found or API endpoint error';
    } else if (status === 429) {
      errorMessage = 'API rate limit exceeded, please try again later';
    } else if (status !== undefined) {
      errorMessage = `API request failed (HTTP ${Math.floor(status / 100)}xx)`;
    } else {
      // Refused, unresolvable, timed-out, redirecting and policy-blocked
      // targets, and unreadable responses, all get the same answer.
      errorMessage = 'Cannot connect to API server, please check the Base URL';
    }

    return apiError('INTERNAL_ERROR', 500, errorMessage);
  }
}

export const POST = withAccessCode(POSTHandler);
