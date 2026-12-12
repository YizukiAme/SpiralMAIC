import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import { APICallError } from 'ai';

const mocks = vi.hoisted(() => ({
  callLLM: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('@/lib/ai/llm', () => ({
  callLLM: mocks.callLLM,
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: mocks.logError,
    debug: vi.fn(),
  }),
}));

async function postVerifyModel(body: Record<string, unknown>) {
  const { POST } = await import('@/app/api/verify-model/route');
  const request = new Request('http://localhost/api/verify-model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return POST(request as unknown as NextRequest);
}

describe('POST /api/verify-model', () => {
  beforeEach(async () => {
    vi.resetModules();
    const { setDeploymentConfigForTests } = await import('@/lib/server/model-config/runtime');
    setDeploymentConfigForTests({
      layer: {
        source: 'deployment',
        config: {
          providers: { operator: { preset: 'openai', apiKey: 'test-key', models: ['gpt-5'] } },
        },
      },
      legacy: false,
      notices: [],
    });
    vi.restoreAllMocks();
    mocks.callLLM.mockReset();
    mocks.callLLM.mockResolvedValue({ text: 'OK' });
  });

  it('rejects requests without a model name', async () => {
    const res = await postVerifyModel({});
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json).toMatchObject({
      success: false,
      errorCode: 'MISSING_REQUIRED_FIELD',
    });
    expect(mocks.callLLM).not.toHaveBeenCalled();
  });

  it('uses the unified LLM wrapper with thinking disabled for connection checks', async () => {
    const res = await postVerifyModel({
      provider: 'operator',
      model: 'gpt-5',
    });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toMatchObject({
      success: true,
      message: 'Connection successful',
      response: 'OK',
    });
    expect(mocks.callLLM).toHaveBeenCalledWith(
      {
        model: expect.objectContaining({ modelId: 'gpt-5' }),
        prompt: 'Say "OK" if you can hear me.',
        maxOutputTokens: 64,
      },
      'verify-model',
      undefined,
      { mode: 'disabled', enabled: false },
    );
  });

  it('refuses an unsaved account when workspace providers are disabled', async () => {
    const runtime = await import('@/lib/server/model-config/runtime');
    runtime.setDeploymentConfigForTests({
      layer: { source: 'deployment', config: { allowUserKeys: false } },
      legacy: false,
      notices: [],
    });
    const res = await postVerifyModel({ account: 'openai-codex', modelId: 'test' });
    expect(res.status).toBe(403);
    expect(mocks.callLLM).not.toHaveBeenCalled();
  });

  function apiCallError(statusCode: number) {
    return new APICallError({
      message: 'internal-secret-body',
      url: 'http://10.0.0.5/v1/chat/completions',
      requestBodyValues: {},
      statusCode,
      responseBody: 'internal-secret-body',
    });
  }

  it('allows retrying a temporary ChatGPT verification outage for both a saved provider and a direct model', async () => {
    const guard = await import('@/lib/server/chatgpt-plan/http');
    vi.spyOn(guard, 'planAuthRoute').mockImplementation((_req, check) =>
      check({} as never, new URL('http://localhost')),
    );
    const native = await import('@/lib/server/model-config/native-language');
    const { PlanOAuthError } = await import('@/lib/server/chatgpt-plan/oauth');
    const saved = await import('@/lib/server/model-config/saved-provider');
    const issue = new PlanOAuthError('Temporary identity verification outage', 'temporary');
    const loader = vi.spyOn(saved, 'savedLanguageModel').mockRejectedValueOnce(issue);
    try {
      vi.spyOn(native, 'resolveNativeLanguageModel').mockRejectedValueOnce(issue);
      for (const body of [
        { provider: 'subscription', model: 'visible' },
        { account: 'chatgpt-plan', modelId: 'visible' },
      ]) {
        const res = await postVerifyModel(body);
        expect(res.status).toBe(503);
        expect(await res.json()).toMatchObject({ errorCode: 'UPSTREAM_ERROR' });
      }
    } finally {
      loader.mockRestore();
    }
  });

  it.each([
    [false, 'rate_limited'],
    [true, 'subscription_sharing_usage_limit_exceeded'],
  ])(
    'distinguishes a temporary ChatGPT 429 from exhausted plan usage (exhausted=%s)',
    async (exhausted, reason) => {
      const { ProviderQuotaExhaustedError } = await import('@/lib/server/provider-quota');
      const cause = exhausted
        ? new ProviderQuotaExhaustedError('chatgpt-plan', 'plan cap')
        : undefined;
      mocks.callLLM.mockRejectedValue(
        Object.assign(new Error('private upstream details', { cause }), { statusCode: 429 }),
      );
      const saved = await import('@/lib/server/model-config/saved-provider');
      vi.spyOn(saved, 'savedLanguageModel').mockResolvedValue({
        providerId: 'chatgpt-plan',
        model: {},
      } as Awaited<ReturnType<typeof saved.savedLanguageModel>>);
      const res = await postVerifyModel({ provider: 'subscription', model: 'visible-model' });
      expect(res.status).toBe(429);
      const json = await res.json();
      expect(json).toMatchObject({ errorCode: 'RATE_LIMITED', reason });
      expect(json.error.includes('chatgpt.com/settings/usage')).toBe(exhausted);
      expect(json.error).not.toContain('private upstream details');
    },
  );

  it.each([
    [401, 'API key is invalid or expired'],
    [403, 'API key is invalid or expired'],
    [404, 'Model not found or API endpoint error'],
    [429, 'API rate limit exceeded, please try again later'],
    [502, 'API request failed (HTTP 5xx)'],
    [418, 'API request failed (HTTP 4xx)'],
  ])('maps an upstream %i by status and never echoes the body', async (status, message) => {
    mocks.callLLM.mockRejectedValue(apiCallError(status));

    const res = await postVerifyModel({ provider: 'operator', model: 'gpt-5' });
    const json = await res.json();

    expect(res.status).toBe(500);
    expect(json).toEqual({ success: false, errorCode: 'INTERNAL_ERROR', error: message });
  });

  it.each([
    new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 10.0.0.5:80') }),
    new Error('getaddrinfo ENOTFOUND internal.test'),
    new SyntaxError('Unexpected token < in JSON at position 0: <html>internal-secret</html>'),
    Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }),
  ])('answers a transport or parse failure with one fixed message (%s)', async (error) => {
    mocks.callLLM.mockRejectedValue(error);

    const res = await postVerifyModel({ provider: 'operator', model: 'gpt-5' });

    expect(await res.json()).toEqual({
      success: false,
      errorCode: 'INTERNAL_ERROR',
      error: 'Cannot connect to API server, please check the Base URL',
    });
  });
});
