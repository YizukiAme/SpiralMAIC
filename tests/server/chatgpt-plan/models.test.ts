import { generateText } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listChatGPTPlanModels, resolveChatGPTPlanModel } from '@/lib/server/chatgpt-plan/models';

afterEach(() => vi.unstubAllGlobals());

function session() {
  return {
    access: vi.fn(async (_account?: string, _refresh?: boolean) => ({
      accessToken: 'plan-token',
      accountId: 'selected-account',
      signal: new AbortController().signal,
    })),
  };
}

const catalog = {
  models: [
    { slug: 'zeta', display_name: 'Zeta', visibility: 'list', priority: 99 },
    { slug: 'internal', display_name: 'Internal', visibility: 'hide' },
    { slug: 'alpha', display_name: 'Alpha', visibility: 'list', priority: 1 },
  ],
};

describe('ChatGPT plan model discovery', () => {
  it('uses the selected account’s public catalog and preserves visible server order', async () => {
    const upstream = vi.fn<typeof fetch>(async () => Response.json(catalog));
    vi.stubGlobal('fetch', upstream);
    const models = await listChatGPTPlanModels(session());
    expect(models.map(({ id, name }) => [id, name])).toEqual([
      ['zeta', 'Zeta'],
      ['alpha', 'Alpha'],
    ]);
    const [url, options] = upstream.mock.calls[0]!;
    expect(url).toBe('https://api.openai.com/v1/models');
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer plan-token');
    expect(options).toMatchObject({ cache: 'no-store', redirect: 'error' });
  });

  it('uses a slug as the label if the display name is malformed and only reports advertised capabilities', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({
        models: [
          {
            slug: 'visible',
            display_name: { private: true },
            visibility: 'list',
            context_window: -1,
          },
          { slug: 7, visibility: 'list' },
          { slug: 'hidden' },
        ],
      }),
    );
    const models = await listChatGPTPlanModels(session());
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ id: 'visible', name: 'visible' });
    expect(models[0]).not.toHaveProperty('contextWindow');
    expect(models[0]?.capabilities?.tools).toBeUndefined();
    expect(models[0]?.capabilities?.vision).toBeUndefined();
  });

  it('reports malformed JSON as an invalid model catalog', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>'));
    await expect(listChatGPTPlanModels(session())).rejects.toMatchObject({
      code: 'invalid_catalog',
      statusCode: 502,
    });
  });

  it('does not use other catalogs or undisclosed models when lookup fails', async () => {
    const upstream = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'billable-api-model' }] }))
      .mockResolvedValueOnce(Response.json(catalog));
    vi.stubGlobal('fetch', upstream);
    await expect(listChatGPTPlanModels(session())).rejects.toThrow(/catalog/i);
    await expect(resolveChatGPTPlanModel(session(), 'internal')).rejects.toThrow(/model/i);
    expect(upstream.mock.calls.map(([url]) => url)).toEqual([
      'https://api.openai.com/v1/models',
      'https://api.openai.com/v1/models',
    ]);
  });

  it('shares discovery for parallel course stages and fetches another catalog immediately after switching', async () => {
    let active = { accountId: 'a', accessToken: 'token-a', signal: new AbortController().signal };
    const auth = { access: async () => active };
    const upstream = vi.fn<typeof fetch>(async (_url, init) => {
      const modelId =
        new Headers(init?.headers).get('authorization') === 'Bearer token-a' ? 'first' : 'second';
      return Response.json({
        models: [{ slug: modelId, display_name: modelId, visibility: 'list' }],
      });
    });
    vi.stubGlobal('fetch', upstream);
    const [, first] = await Promise.all([
      listChatGPTPlanModels(auth),
      resolveChatGPTPlanModel(auth, 'first'),
    ]);
    expect(first.modelInfo.id).toBe('first');
    await resolveChatGPTPlanModel(auth, 'first');
    expect(upstream).toHaveBeenCalledTimes(1);
    active = { accountId: 'b', accessToken: 'token-b', signal: new AbortController().signal };
    expect((await listChatGPTPlanModels(auth)).map((model) => model.id)).toEqual(['second']);
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it('anchors a resolved model to the account that advertised it', async () => {
    const upstream = vi.fn<typeof fetch>(async () => Response.json(catalog));
    vi.stubGlobal('fetch', upstream);
    const auth = session();
    const resolved = await resolveChatGPTPlanModel(auth, 'zeta');
    expect(resolved.model).toMatchObject({ provider: 'chatgpt-plan', modelId: 'zeta' });
    expect(JSON.stringify(resolved)).not.toContain('plan-token');
    expect(resolved).not.toHaveProperty('apiKey');
    auth.access.mockImplementation(async (expected) => {
      if (expected === 'selected-account') throw new Error('The selected account changed');
      return { accessToken: 'new-token', accountId: 'new', signal: new AbortController().signal };
    });
    await expect(
      generateText({ model: resolved.model, prompt: 'Hi', maxRetries: 0 }),
    ).rejects.toThrow(/account changed/);
    expect(upstream).toHaveBeenCalledTimes(1);
  });
});
