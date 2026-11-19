import 'server-only';
import { createOpenAI } from '@ai-sdk/openai';
import {
  APICallError,
  parseJsonEventStream,
  wrapLanguageModel,
  type LanguageModelMiddleware,
} from 'ai';
import { z } from 'zod';
import { ProviderQuotaExhaustedError } from '@/lib/server/provider-quota';
import {
  CHATGPT_PLAN_LIMIT as LIMIT,
  CHATGPT_PLAN_USAGE_URL as USAGE,
} from '@/lib/ai/chatgpt-plan';

const BASE_URL = 'https://api.openai.com/v1';

export interface ChatGPTPlanAccess {
  access(
    expectedAccountId?: string,
    forceRefresh?: boolean,
    rejectedAccessToken?: string,
  ): Promise<{
    accessToken: string;
    accountId: string;
    signal: AbortSignal;
  }>;
}

export type PlanGrant = Awaited<ReturnType<ChatGPTPlanAccess['access']>>;

const RATE_LIMITED = 'ChatGPT plan requests are being rate limited. Try again later.';
const recovery: Record<string, [number, string]> = {
  rate_limit_exceeded: [429, RATE_LIMITED],
  [LIMIT]: [429, 'The ChatGPT plan usage limit for this app was reached. Check ' + USAGE],
  subscription_sharing_usage_unavailable: [503, 'ChatGPT could not check usage. Try again later.'],
  subscription_sharing_user_not_eligible: [
    403,
    'ChatGPT plan usage is unavailable for this account or workspace.',
  ],
  subscription_sharing_unsupported_capability: [
    400,
    'This request uses a capability unavailable on the ChatGPT plan.',
  ],
  subscription_sharing_route_not_supported: [
    403,
    'This route is unavailable for ChatGPT plan usage.',
  ],
  subscription_sharing_invalid_user: [
    401,
    'OpenAI could not validate the selected ChatGPT account.',
  ],
  chatpass_v2_scope_not_authorized: [403, 'The ChatGPT grant does not authorize this request.'],
  chatpass_v2_invalid_authorization_context: [403, 'OpenAI could not validate this ChatGPT grant.'],
  subscription_sharing_user_unavailable: [
    503,
    'ChatGPT could not check the selected account. Try again later.',
  ],
};

export class ChatGPTPlanRequestError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
    readonly requestId?: string,
    readonly param?: string,
    readonly upstreamStatus?: number,
    /** Upstream diagnostic, kept out of the user-facing message. */
    readonly responseBody?: unknown,
  ) {
    super(
      message,
      code === LIMIT
        ? { cause: new ProviderQuotaExhaustedError('chatgpt-plan', message, { publicCode: LIMIT }) }
        : undefined,
    );
    this.name = 'ChatGPTPlanRequestError';
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function failure(response: Response, body: unknown) {
  const data = record(body);
  const error = record(
    data.type === 'response.failed' ? record(data.response).error : (data.error ?? data),
  );
  const id = response.headers.get('x-request-id') ?? undefined;
  const code =
    typeof error.code === 'string'
      ? error.code
      : response.ok
        ? 'response_failed'
        : 'http_' + response.status;
  const action = Object.hasOwn(recovery, code) ? recovery[code] : undefined;
  const status = response.ok ? (action?.[0] ?? 502) : response.status;
  const messages: Record<number, string> = {
    401: 'OpenAI could not authorize the selected ChatGPT account. Check the sign-in and plan permission.',
    403: 'OpenAI denied ChatGPT plan access for this account, workspace, or region.',
    429: RATE_LIMITED,
    503: 'ChatGPT plan usage is temporarily unavailable. Try again later.',
  };
  const param = typeof error.param === 'string' ? error.param : undefined;
  const message = action?.[1] ?? messages[status] ?? 'The ChatGPT plan request failed.';
  return new ChatGPTPlanRequestError(message, status, code, id, param, response.status, body);
}

/** All credentials go to these two public routes. SDK and caller headers never provide authentication. */
export async function requestPlanEndpoint(
  session: ChatGPTPlanAccess,
  endpoint: 'models' | 'responses',
  grant: PlanGrant,
  options: { body?: string; signal?: AbortSignal } = {},
) {
  // The deadline covers headers, body, and the one possible bearer renewal.
  const deadline = AbortSignal.timeout(endpoint === 'models' ? 15_000 : 15 * 60_000);
  const signals = [deadline, grant.signal];
  if (options.signal) signals.push(options.signal);
  const signal = AbortSignal.any(signals);
  let token = grant.accessToken;
  let renewed = false;
  for (;;) {
    signal.throwIfAborted();
    const response = await fetch(BASE_URL + '/' + endpoint, {
      method: endpoint === 'models' ? 'GET' : 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        ...(options.body
          ? { 'content-type': 'application/json', accept: 'text/event-stream' }
          : {}),
      },
      body: options.body,
      cache: 'no-store',
      redirect: 'error',
      signal,
    });
    signal.throwIfAborted();
    if (response.ok) return { response, signal };

    const diagnostic = await response.text();
    signal.throwIfAborted();
    let body: unknown = diagnostic;
    try {
      body = JSON.parse(diagnostic);
    } catch {
      /* Direct admission can also return plain text. */
    }
    const error = failure(response, body);
    // A named grant/eligibility rejection needs its own recovery.
    if (
      response.status !== 401 ||
      renewed ||
      !['http_401', 'invalid_token', 'token_expired'].includes(error.code)
    )
      throw error;
    const refreshed = await session.access(grant.accountId, true, token);
    if (refreshed.accountId !== grant.accountId) throw changedAccount();
    token = refreshed.accessToken;
    renewed = true;
  }
}

function changedAccount() {
  return new ChatGPTPlanRequestError(
    'The selected ChatGPT account changed.',
    401,
    'account_changed',
  );
}

const frameSchema = z.looseObject({ type: z.string() });

/** OpenAI requires SSE for both SDK entry points. A completed event also contains the full response. */
async function adaptResponse(response: Response, stream: boolean, signal: AbortSignal) {
  const incomplete = (message: string) =>
    new ChatGPTPlanRequestError(
      message,
      502,
      'incomplete_response',
      response.headers.get('x-request-id') ?? undefined,
      undefined,
      response.status,
    );
  if (!response.body) throw incomplete('ChatGPT returned an empty response.');
  let completed = false;
  const events = parseJsonEventStream({ stream: response.body, schema: frameSchema }).pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        signal.throwIfAborted();
        if (!chunk.success) throw incomplete('ChatGPT returned an invalid response event.');
        const event = chunk.value;
        if (event.type === 'response.failed' || event.type === 'error')
          throw failure(response, event);
        if (event.type === 'response.incomplete')
          throw incomplete('ChatGPT returned an incomplete response.');
        completed = event.type === 'response.completed';
        controller.enqueue(event);
        if (completed) controller.terminate();
      },
      flush() {
        if (!completed) throw incomplete('The ChatGPT stream was interrupted before completion.');
      },
    }),
    { signal },
  );
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  if (stream) {
    const encoder = new TextEncoder();
    return new Response(
      events.pipeThrough(
        new TransformStream({
          transform(event, controller) {
            controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'));
          },
        }),
      ),
      { headers },
    );
  }
  for await (const event of events) {
    if (event.type === 'response.completed') {
      headers.set('content-type', 'application/json');
      return Response.json(event.response, { headers });
    }
  }
  throw incomplete('The ChatGPT stream was interrupted before completion.');
}

const allowedProviderTools = new Set([
  'openai.custom',
  'openai.web_search',
  'openai.web_search_preview',
]);
const allowedOptions = new Set([
  'instructions',
  'parallelToolCalls',
  'allowedTools',
  'strictJsonSchema',
  'textVerbosity',
  'reasoningEffort',
  'reasoningSummary',
]);
type CallParams = Parameters<NonNullable<LanguageModelMiddleware['transformParams']>>[0]['params'];

function checkFile(part: { mediaType: string; data: { type: string; data?: unknown } }) {
  // The OpenAI SDK also recognizes legacy file IDs supplied in its data variant.
  const reference =
    part.data.type === 'reference' ||
    (part.data.type === 'data' &&
      typeof part.data.data === 'string' &&
      part.data.data.startsWith('file-'));
  if (/^(audio|video)(?:\/|$)/i.test(part.mediaType) || reference) {
    const feature = reference ? 'Files API references' : part.mediaType;
    throw new ChatGPTPlanRequestError(
      'ChatGPT plan inputs do not support ' + feature + '.',
      400,
      'unsupported_input',
    );
  }
}

function planParams(params: CallParams): CallParams {
  for (const tool of params.tools ?? []) {
    if (tool.type === 'provider' && !allowedProviderTools.has(tool.id)) {
      throw new ChatGPTPlanRequestError(
        'ChatGPT plan usage does not support ' + tool.id + '.',
        400,
        'unsupported_tool',
      );
    }
  }
  for (const message of params.prompt) {
    if (message.role === 'system') continue;
    for (const part of message.content) {
      if (part.type === 'file' || part.type === 'reasoning-file') checkFile(part);
      if (part.type === 'tool-result' && part.output.type === 'content') {
        for (const item of part.output.value) if (item.type === 'file') checkFile(item);
      }
    }
  }
  const choice = params.toolChoice;
  const forcedFunction =
    choice?.type === 'tool' &&
    params.tools?.find(
      (tool) =>
        tool.type === 'function' &&
        tool.name === choice.toolName &&
        !tool.providerOptions?.openai?.namespace,
    );
  return {
    ...params,
    temperature: undefined,
    topP: undefined,
    maxOutputTokens: undefined,
    providerOptions: {
      openai: {
        ...Object.fromEntries(
          Object.entries(params.providerOptions?.openai ?? {}).filter(([option]) =>
            allowedOptions.has(option),
          ),
        ),
        // The SDK's default forced choice treats a local function named web_search as the hosted tool.
        // allowedTools resolves the actual declared tool before the request is serialized.
        ...(forcedFunction
          ? { allowedTools: { mode: 'required', toolNames: [forcedFunction.name] } }
          : {}),
        store: false,
        systemMessageMode: 'developer',
        include: ['reasoning.encrypted_content'],
        passThroughUnsupportedFiles: true,
      },
    },
  };
}

interface SDKResponsesBody {
  input: Array<Record<string, unknown>>;
  stream?: boolean;
  tools?: Array<{ type: string; name?: string }>;
  tool_choice?:
    | string
    | { type: string; mode?: string; tools?: Array<{ type: string; name?: string }> };
}

function planBody(body: SDKResponsesBody) {
  // Replaying content under store:false requires only the local call_id relationships.
  const input = body.input.map(({ id: _itemId, ...item }) => item);
  const tools = body.tools ?? [];
  const local = tools.filter((tool) => tool.type === 'function' || tool.type === 'custom');
  const hosted = tools.filter((tool) => tool.type !== 'function' && tool.type !== 'custom');
  // additional_tools keeps function/custom names valid in tool choices and future call outputs.
  if (local.length) input.unshift({ type: 'additional_tools', role: 'developer', tools: local });
  let choice = body.tool_choice;
  if (
    typeof choice === 'object' &&
    choice.type === 'allowed_tools' &&
    choice.mode === 'required' &&
    choice.tools?.length === 1
  ) {
    choice = choice.tools[0];
  }
  return JSON.stringify({
    ...body,
    input,
    store: false,
    stream: true,
    tools: hosted.length ? hosted : undefined,
    tool_choice: choice,
  });
}

function planStreamError(error: unknown) {
  return APICallError.isInstance(error) && error.cause instanceof ChatGPTPlanRequestError
    ? error.cause
    : error;
}

// The SDK wraps errors reading an HTTP 200 body. Deliver the plan failure as an SDK error part
// so a consumer can keep already streamed text and display the actual recovery action.
const streamWithPlanErrors: NonNullable<LanguageModelMiddleware['wrapStream']> = async ({
  doStream,
}) => {
  try {
    const result = await doStream();
    const reader = result.stream.getReader();
    return {
      ...result,
      stream: new ReadableStream({
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) controller.close();
            else controller.enqueue(value);
          } catch (error) {
            controller.enqueue({ type: 'error', error: planStreamError(error) });
            controller.close();
          }
        },
        cancel: (reason) => reader.cancel(reason),
      }),
    };
  } catch (error) {
    throw planStreamError(error);
  }
};

export function createChatGPTPlanModel(
  session: ChatGPTPlanAccess,
  accountId: string,
  lifetime: AbortSignal,
  modelId: string,
) {
  const client = createOpenAI({
    baseURL: BASE_URL,
    // The SDK requires an explicit value to avoid reading OPENAI_API_KEY. Only requestPlanEndpoint supplies a bearer.
    apiKey: '',
    fetch: async (_url, options) => {
      const body: SDKResponsesBody = JSON.parse(String(options?.body));
      const signal = options?.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime;
      signal.throwIfAborted();
      const grant = await session.access(accountId);
      if (grant.accountId !== accountId) throw changedAccount();
      const request = await requestPlanEndpoint(session, 'responses', grant, {
        signal,
        body: planBody(body),
      });
      return adaptResponse(request.response, body.stream === true, request.signal);
    },
  });
  return wrapLanguageModel({
    model: client.responses(modelId),
    providerId: 'chatgpt-plan',
    middleware: {
      specificationVersion: 'v4',
      // The SDK can pass direct file URLs through without downloading them on the app server.
      overrideSupportedUrls: () => ({ '*': [/^https?:\/\//i] }),
      transformParams: async ({ params }) => planParams(params),
      wrapStream: streamWithPlanErrors,
    },
  });
}
