import { resolveNativeLanguageModel } from '@/lib/server/model-config/native-language';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachedModelFallback } from '@/lib/ai/model-fallbacks';
import { callLLM } from '@/lib/ai/llm';
import { runFailureCode } from '@/lib/server/generation/run/failure-code';
import { runFailureText } from '@/lib/generation-run-client/failure-message';
import { resolveAgentDriverModel } from '@/lib/server/agent-runtime/agent-driver-model';
import {
  setDeploymentConfigForTests,
  setWorkspaceLayerLoaderForTests,
} from '@/lib/server/model-config/runtime';
import { resolveModel } from '@/lib/server/resolve-model';

const access = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/chatgpt-plan/session', () => ({ getChatGPTPlanSession: () => ({ access }) }));

describe('ChatGPT plan selection and billing in course generation and classroom chat', () => {
  beforeEach(() => {
    vi.stubEnv('OPENMAIC_CHATGPT_PLAN_ENABLED', 'true');
    vi.stubEnv('OPENMAIC_PUBLISH_ADDRESS', '127.0.0.1');
    vi.stubEnv('OWNER_SINGLE_USER', 'true');
    vi.stubEnv('MODEL_FALLBACK', 'openai:gpt-backup');
    setDeploymentConfigForTests({ layer: null, legacy: false, notices: [] });
    const assignment = { model: 'subscription:visible', fallback: 'api:gpt-backup' };
    setWorkspaceLayerLoaderForTests(async () => ({
      source: 'workspace',
      config: {
        providers: {
          subscription: { preset: 'chatgpt-plan' },
          api: { preset: 'openai', apiKey: 'fixture-api-key' },
        },
        slots: { llm: assignment, agent: assignment },
      },
    }));
    access.mockResolvedValue({
      accountId: 'selected',
      accessToken: 'selected-account-token',
      signal: new AbortController().signal,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (url, options) => {
        expect(url).toBe('https://api.openai.com/v1/models');
        expect(new Headers(options?.headers).get('authorization')).toBe(
          'Bearer selected-account-token',
        );
        return Response.json({
          models: [{ slug: 'visible', visibility: 'list', supports_parallel_tool_calls: true }],
        });
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    setDeploymentConfigForTests();
    setWorkspaceLayerLoaderForTests();
  });

  it('uses the selected account on all entry points even when a different key or fallback exists', async () => {
    const direct = await resolveNativeLanguageModel({
      providerId: 'chatgpt-plan',
      modelId: 'visible',
      serverManaged: false,
    });
    expect(direct).toBeTruthy();
    const connections = [
      direct!,
      await resolveModel({ stage: 'overtime-outline', workspaceId: 'owner' }),
      await resolveModel({ stage: 'chat-adapter', requireToolCalling: true, workspaceId: 'owner' }),
      (await resolveAgentDriverModel('owner')).connection,
    ];
    expect(connections.map(({ serverManaged }) => serverManaged)).toEqual([
      false,
      true,
      true,
      true,
    ]);
    for (const connection of connections) {
      expect(connection).toMatchObject({
        providerId: 'chatgpt-plan',
        modelId: 'visible',
        apiKey: '',
        modelInfo: { capabilities: { tools: true } },
      });
      const fallback = attachedModelFallback(connection.model);
      expect(fallback).toBeDefined();
      expect(await fallback!()).toBeNull();
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reports the account’s missing model before constructing a different provider', async () => {
    await expect(
      resolveNativeLanguageModel({
        providerId: 'chatgpt-plan',
        modelId: 'unlisted',
        serverManaged: false,
      }),
    ).rejects.toMatchObject({
      code: 'model_unavailable',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('preserves the plan usage action when a course stops without billing its API-key fallback', async () => {
    const { model } = await resolveModel({ stage: 'overtime-outline', workspaceId: 'owner' });
    const code = 'subscription_sharing_usage_limit_exceeded';
    const calls = vi.fn<typeof fetch>(async () =>
      Response.json({ error: { code } }, { status: 429 }),
    );
    vi.stubGlobal('fetch', calls);
    const error = await callLLM(
      { model, prompt: 'Course outline', maxRetries: 0 },
      'overtime-outline',
    ).catch((cause: unknown) => cause);
    expect(runFailureCode(error)).toEqual({ errorCode: code, statusCode: 429 });
    expect(runFailureText({ ...runFailureCode(error), step: 'outline', message: '' })).toEqual({
      key: 'settings.chatgptPlan.limit',
    });
    expect(calls).toHaveBeenCalledTimes(1);
    expect(new Headers(calls.mock.calls[0]?.[1]?.headers).get('authorization')).toBe(
      'Bearer selected-account-token',
    );
  });
});
