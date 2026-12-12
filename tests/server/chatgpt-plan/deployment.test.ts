import { afterEach, describe, expect, it, vi } from 'vitest';
import { getProviderPreset } from '@/lib/config/provider-presets';
import { resolveNativeLanguageModel } from '@/lib/server/model-config/native-language';

afterEach(() => vi.unstubAllEnvs());

describe('ChatGPT plan preview on a personal installation', () => {
  it('uses a dedicated OAuth preset with no bundled models or API key', () => {
    expect(getProviderPreset('chatgpt-plan')).toMatchObject({
      credentialMode: 'oauth',
      capabilities: { chat: { registryId: 'chatgpt-plan' } },
    });
  });

  it('refuses an explicit model request when the operator has not enabled plan usage', async () => {
    vi.stubEnv('OPENMAIC_CHATGPT_PLAN_ENABLED', '');
    await expect(
      resolveNativeLanguageModel({
        providerId: 'chatgpt-plan',
        modelId: 'unlisted',
        serverManaged: false,
      }),
    ).rejects.toThrow(/ChatGPT plan.*disabled/i);
  });

  it.each([
    ['OWNER_SINGLE_USER', 'false', 'single-user'],
    ['OPENMAIC_PUBLISH_ADDRESS', '', 'loopback'],
    ['OPENMAIC_PUBLISH_ADDRESS', '0.0.0.0', 'loopback'],
    ['VERCEL', '1', 'hosted'],
    ['PERSISTENCE_SHARED_OWNER_ID', 'team', 'single-user'],
    ['OPENMAIC_APP_ORIGIN', 'https://school.example', 'loopback'],
  ])('refuses the preview for %s=%s', async (key, value, reason) => {
    vi.stubEnv('OPENMAIC_CHATGPT_PLAN_ENABLED', 'true');
    vi.stubEnv('OWNER_SINGLE_USER', 'true');
    vi.stubEnv('OPENMAIC_PUBLISH_ADDRESS', '127.0.0.1');
    vi.stubEnv(key, value);
    const { chatGPTPlanUnavailableReason } = await import('@/lib/server/chatgpt-plan/deployment');
    expect(chatGPTPlanUnavailableReason()).toBe(reason);
  });
});
