import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DeploymentLayer } from '@/lib/server/model-config/deployment-layer';
import type { ModelConfigLayer } from '@/lib/server/model-config/resolve-slot';

// Exercise the public stage resolver against deployment and workspace settings.
const mocks = vi.hoisted(() => ({
  getModelCalls: [] as Array<Record<string, unknown>>,
  serverManaged: false,
  deployment: { layer: null, legacy: false, notices: [] } as DeploymentLayer,
  workspace: null as ModelConfigLayer | null,
}));

vi.mock('@/lib/ai/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ai/providers')>();
  return {
    ...actual,
    getModel: (args: Record<string, unknown>) => {
      mocks.getModelCalls.push(args);
      return { model: { id: args.modelId }, modelInfo: undefined };
    },
  };
});

vi.mock('@/lib/server/provider-config', () => ({
  isServerConfiguredProvider: () => mocks.serverManaged,
  resolveApiKey: (_id: string, clientKey: string) => clientKey || 'server-key',
  resolveBaseUrl: (_id: string, clientBaseUrl?: string) => clientBaseUrl,
  resolveProxy: () => undefined,
}));

vi.mock('@/lib/server/ssrf-guard', () => ({
  validateUrlForSSRF: async () => null,
  validateClientBaseUrl: async () => null,
}));

const operator: ModelConfigLayer = {
  source: 'deployment',
  config: { providers: { openai: { preset: 'openai', apiKey: 'sk-operator' } } },
};
// What DEFAULT_MODEL translates to: the operator's providers and the default model.
const legacyDefault: ModelConfigLayer = {
  source: 'deployment',
  config: { ...operator.config, slots: { llm: 'openai:gpt-5.6', agent: null } },
};

describe('resolveModel', () => {
  beforeEach(async () => {
    vi.resetModules();
    mocks.getModelCalls.length = 0;
    mocks.serverManaged = false;
    mocks.deployment = { layer: null, legacy: false, notices: [] };
    mocks.workspace = null;
    const runtime = await import('@/lib/server/model-config/runtime');
    // Read at lookup time, so a case can set mocks.deployment after this.
    runtime.setDeploymentConfigForTests({
      get layer() {
        return mocks.deployment.layer;
      },
      get legacy() {
        return mocks.deployment.legacy;
      },
      notices: [],
    });
    runtime.setWorkspaceLayerLoaderForTests(async () => mocks.workspace);
  });

  afterEach(async () => {
    const runtime = await import('@/lib/server/model-config/runtime');
    runtime.setDeploymentConfigForTests();
    runtime.setWorkspaceLayerLoaderForTests();
  });

  it('fails loudly when nothing is configured and the request names nothing', async () => {
    const { resolveModel } = await import('@/lib/server/resolve-model');
    await expect(resolveModel({ stage: 'scene-content' })).rejects.toThrow(
      /No model is configured for course.content/,
    );
  });

  it('uses the legacy default model when the request names nothing', async () => {
    mocks.deployment = { layer: legacyDefault, legacy: true, notices: [] };
    const { resolveModel } = await import('@/lib/server/resolve-model');
    const r = await resolveModel({ stage: 'scene-content' });
    expect(r).toMatchObject({ modelString: 'openai:gpt-5.6', apiKey: 'sk-operator' });
  });

  it('refuses a model assertion that no longer matches the configured slot', async () => {
    mocks.deployment = { layer: legacyDefault, legacy: true, notices: [] };
    const { resolveModel } = await import('@/lib/server/resolve-model');
    await expect(
      resolveModel({
        stage: 'scene-content',
        expectedResolvedModel: { providerId: 'openai', modelId: 'different' },
      }),
    ).rejects.toMatchObject({ code: 'RESOLVED_MODEL_MISMATCH' });
  });

  it('lets a configured slot win over everything the request names', async () => {
    mocks.deployment = { layer: legacyDefault, legacy: true, notices: [] };
    mocks.workspace = {
      source: 'workspace',
      config: {
        providers: { ds: { preset: 'deepseek', apiKey: 'sk-user' } },
        slots: { 'course.content': { model: 'ds:deepseek-v4-pro', thinking: { enabled: false } } },
      },
    };
    const { resolveModel } = await import('@/lib/server/resolve-model');
    const r = await resolveModel({
      stage: 'scene-content:quiz',
      workspaceId: 'user:alice',
    });
    expect(r).toMatchObject({
      modelString: 'deepseek:deepseek-v4-pro',
      apiKey: 'sk-user',
      thinkingConfig: { enabled: false },
      serverManaged: true,
    });
    expect(mocks.getModelCalls.at(-1)).toMatchObject({ providerId: 'deepseek', apiKey: 'sk-user' });
  });

  it('reads no workspace settings without a workspace', async () => {
    mocks.workspace = {
      source: 'workspace',
      config: {
        providers: { ds: { preset: 'deepseek', apiKey: 'sk-user' } },
        slots: { llm: 'ds:deepseek-v4-pro' },
      },
    };
    const { resolveModel } = await import('@/lib/server/resolve-model');
    await expect(resolveModel({ stage: 'quiz-grade' })).rejects.toThrow(/No model is configured/);
  });

  it('refuses a request for a slot the configuration turned off', async () => {
    mocks.deployment = {
      layer: { source: 'deployment', config: { slots: { 'course.actions': null } } },
      legacy: false,
      notices: [],
    };
    const { resolveModel } = await import('@/lib/server/resolve-model');
    await expect(resolveModel({ stage: 'scene-actions' })).rejects.toThrow(
      /course.actions capability is turned off/,
    );
    expect(mocks.getModelCalls).toHaveLength(0);
  });
});
