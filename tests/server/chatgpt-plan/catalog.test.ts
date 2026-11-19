import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withAccountModelSettings } from '@/lib/server/model-config/account-view';
import type { ChatGPTPlanStatus } from '@/lib/server/chatgpt-plan/session';
import { compatiblePreset, makeView, workspaceProvider } from '../../model-settings/fixtures';

const auth = vi.hoisted(() => ({ status: vi.fn(), access: vi.fn() }));
vi.mock('@/lib/server/chatgpt-plan/session', () => ({ getChatGPTPlanSession: () => auth }));
vi.mock('@/lib/server/codex/server-provider', () => ({
  getCodexNativeServerProvider: async () => null,
  getCodexNativeImageProvider: async () => null,
}));

const preset = {
  ...compatiblePreset,
  id: 'chatgpt-plan',
  capabilities: { chat: { registryId: 'chatgpt-plan', models: [] } },
};
const saved = makeView({ providers: [workspaceProvider('teaching', preset)], presets: [preset] });
const connected: ChatGPTPlanStatus = { connected: true, activeAccountId: 'account', accounts: [] };

describe('ChatGPT plan discovery in model settings', () => {
  beforeEach(() => {
    vi.stubEnv('OPENMAIC_CHATGPT_PLAN_ENABLED', 'true');
    vi.stubEnv('OWNER_SINGLE_USER', 'true');
    vi.stubEnv('OPENMAIC_PUBLISH_ADDRESS', '127.0.0.1');
    auth.status.mockReset().mockResolvedValue(connected);
    auth.access.mockReset().mockResolvedValue({
      accountId: 'account',
      accessToken: 'private',
      signal: new AbortController().signal,
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([
    [401, 'subscription_sharing_invalid_user', 'expired'],
    [403, 'subscription_sharing_user_not_eligible', 'forbidden'],
    [403, 'chatpass_v2_scope_not_authorized', 'permission'],
    [429, 'subscription_sharing_usage_limit_exceeded', 'limit'],
    [429, 'rate_limit_exceeded', 'rateLimited'],
    [503, 'subscription_sharing_usage_unavailable', 'serviceUnavailable'],
    [502, undefined, 'serviceUnavailable'],
  ])(
    'publishes recovery for %i / %s to both saved providers and presets',
    async (status, code, reason) => {
      vi.stubGlobal('fetch', async () =>
        Response.json(
          { error: { code, message: 'private diagnostic' } },
          { status: Number(status) },
        ),
      );
      const view = await withAccountModelSettings(saved);
      for (const entry of [view.providers[0], view.presets[0]]) {
        expect(entry.capabilities.chat).toMatchObject({ models: [], catalogError: reason });
      }
      expect(view.providers[0].connected).toBe(true);
      expect(JSON.stringify(view)).not.toContain('private diagnostic');
    },
  );

  it('only reports an empty catalog after a successful lookup', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ models: [] }));
    const view = await withAccountModelSettings(saved);
    expect(view.providers[0].capabilities.chat?.models).toEqual([]);
    expect(view.providers[0].capabilities.chat?.catalogError).toBeUndefined();
  });

  it('clears a temporary issue when a later catalog succeeds without reconnecting', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({ detail: 'temporarily unavailable' }, { status: 503 }),
        )
        .mockResolvedValueOnce(
          Response.json({ models: [{ slug: 'visible', visibility: 'list' }] }),
        ),
    );
    const failed = await withAccountModelSettings(saved);
    const recovered = await withAccountModelSettings(failed);
    expect(recovered.providers[0].connected).toBe(true);
    expect(recovered.providers[0].capabilities.chat?.catalogError).toBeUndefined();
    expect(recovered.providers[0].capabilities.chat?.models).toMatchObject([{ id: 'visible' }]);
  });

  it('does not query models while signed out or waiting for consent', async () => {
    const network = vi.fn();
    vi.stubGlobal('fetch', network);
    auth.status.mockResolvedValueOnce({ connected: false, accounts: [] });
    expect((await withAccountModelSettings(saved)).providers[0].connected).toBe(false);
    auth.status.mockResolvedValueOnce({
      ...connected,
      connected: false,
      planPermission: 'required',
    });
    const view = await withAccountModelSettings(saved);
    expect(view.providers[0].capabilities.chat?.catalogError).toBe('permission');
    expect(auth.access).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
  });
});
