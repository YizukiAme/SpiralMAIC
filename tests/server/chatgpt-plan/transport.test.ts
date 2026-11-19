import { generateText, Output, stepCountIs, streamText, tool } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { resolveChatGPTPlanModel } from '@/lib/server/chatgpt-plan/models';
import { isUpstreamQuotaExhausted } from '@/lib/server/llm-error-response';

afterEach(() => vi.unstubAllGlobals());

const modelId = 'account-model';
const usage = {
  input_tokens: 4,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens: 2,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: 6,
};
const response = { id: 'resp_test', object: 'response', created_at: 1, model: modelId, usage };
type Event = Record<string, unknown>;

function completionFrames(item: Record<string, unknown>, delta: Event) {
  return [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item, status: 'in_progress', content: [], arguments: '' },
    },
    delta,
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { ...response, status: 'completed', output: [item] } },
  ];
}

function textFrames(text: string) {
  return completionFrames(
    {
      id: 'msg_1',
      type: 'message',
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text, annotations: [] }],
    },
    {
      type: 'response.output_text.delta',
      item_id: 'msg_1',
      output_index: 0,
      content_index: 0,
      delta: text,
    },
  );
}

function streamResponse(events: Event[]) {
  return new Response(
    events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream', 'x-request-id': 'req-1' } },
  );
}

async function withResponses(...responses: Response[]) {
  const upstream = vi.fn<typeof fetch>(async (url) => {
    if (url === 'https://api.openai.com/v1/models') {
      return Response.json({
        models: [{ slug: modelId, display_name: 'Workspace model', visibility: 'list' }],
      });
    }
    if (url !== 'https://api.openai.com/v1/responses')
      throw new Error('Unexpected endpoint ' + url);
    const reply = responses.shift();
    if (!reply) throw new Error('Unexpected request');
    return reply;
  });
  vi.stubGlobal('fetch', upstream);
  const controller = new AbortController();
  const access = vi.fn(async (_account?: string, refresh?: boolean) => ({
    accessToken: refresh ? 'renewed' : 'initial-token',
    accountId: 'account',
    signal: controller.signal,
  }));
  const { model } = await resolveChatGPTPlanModel({ access }, modelId);
  const posts = () =>
    upstream.mock.calls.filter(([url]) => url === 'https://api.openai.com/v1/responses');
  const bodies = () => posts().map(([, init]) => JSON.parse(String(init?.body)));
  return { model, posts, bodies, access, controller };
}

describe('public ChatGPT plan Responses', () => {
  it('keeps structured generation, developer instructions and only permitted request fields', async () => {
    const { model, posts, bodies } = await withResponses(
      streamResponse(textFrames('{"answer":2}')),
    );
    const result = await generateText({
      model,
      maxRetries: 0,
      temperature: 0.8,
      topP: 0.5,
      maxOutputTokens: 400,
      system: 'Return a number',
      prompt: 'One plus one?',
      output: Output.object({ schema: z.object({ answer: z.number() }) }),
      providerOptions: {
        openai: {
          store: true,
          previousResponseId: 'old',
          conversation: 'old',
          metadata: { example: 'private' },
          promptCacheRetention: '24h',
          maxToolCalls: 5,
          truncation: 'auto',
          safetyIdentifier: 'ignored',
          user: 'old',
        },
      },
      headers: { authorization: 'Bearer external', 'openai-project': 'other', cookie: 'private' },
    });
    expect(result.output).toEqual({ answer: 2 });
    expect(result.usage.outputTokens).toBe(2);
    expect(bodies()[0]).toMatchObject({
      model: modelId,
      store: false,
      stream: true,
      input: [
        { role: 'developer' },
        { role: 'user', content: [{ type: 'input_text', text: 'One plus one?' }] },
      ],
      text: { format: { type: 'json_schema' } },
    });
    for (const field of [
      'conversation',
      'previous_response_id',
      'metadata',
      'temperature',
      'top_p',
      'max_output_tokens',
      'max_tool_calls',
      'prompt_cache_retention',
      'truncation',
      'safety_identifier',
      'user',
    ]) {
      expect(bodies()[0]).not.toHaveProperty(field);
    }
    const options = posts()[0]![1]!;
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' });
    const headers = new Headers(options.headers);
    expect(headers.get('authorization')).toBe('Bearer initial-token');
    expect(headers.has('openai-project')).toBe(false);
    expect(headers.has('cookie')).toBe(false);
  });

  it('streams text and usage through the real SDK', async () => {
    const { model } = await withResponses(streamResponse(textFrames('Hello')));
    const result = streamText({ model, prompt: 'Say hello', maxRetries: 0 });
    const deltas = [];
    for await (const text of result.textStream) deltas.push(text);
    expect(deltas.join('')).toBe('Hello');
    expect(await result.finishReason).toBe('stop');
    expect((await result.usage).outputTokens).toBe(2);
  });

  it.each(['generate', 'stream'])(
    'preserves forced local function choices and replays calls and results in %s mode',
    async (mode) => {
      const item = {
        id: 'fc_1',
        type: 'function_call',
        call_id: 'call_1',
        name: 'web_search',
        arguments: '{"id":3}',
        status: 'completed',
      };
      const { model, bodies } = await withResponses(
        streamResponse(
          completionFrames(item, {
            type: 'response.function_call_arguments.delta',
            item_id: 'fc_1',
            output_index: 0,
            delta: item.arguments,
          }),
        ),
        streamResponse(textFrames('Result three')),
      );
      const options = {
        model,
        maxRetries: 0,
        prompt: 'Look up 3',
        stopWhen: stepCountIs(2),
        tools: {
          web_search: tool({
            inputSchema: z.object({ id: z.number() }),
            execute: async ({ id }) => 'Found ' + id,
          }),
        },
        prepareStep: ({ stepNumber }: { stepNumber: number }) => ({
          toolChoice:
            stepNumber === 0
              ? ({ type: 'tool', toolName: 'web_search' } as const)
              : ('none' as const),
        }),
      };
      const result = mode === 'generate' ? await generateText(options) : streamText(options);
      expect(await result.text).toBe('Result three');
      const [first, second] = bodies();
      expect(first.input[0]).toMatchObject({
        type: 'additional_tools',
        role: 'developer',
        tools: [{ type: 'function', name: 'web_search' }],
      });
      expect(first.tools ?? []).toEqual([]);
      expect(first.tool_choice).toEqual({ type: 'function', name: 'web_search' });
      expect(second.tool_choice).toBe('none');
      expect(second.input).toContainEqual(
        expect.objectContaining({
          type: 'function_call',
          call_id: 'call_1',
          arguments: '{"id":3}',
        }),
      );
      expect(second.input).toContainEqual(
        expect.objectContaining({
          type: 'function_call_output',
          call_id: 'call_1',
          output: 'Found 3',
        }),
      );
      expect(second.input.map((item: { type: string }) => item.type)).not.toContain(
        'item_reference',
      );
    },
  );

  it('sends full prior text and encrypted reasoning even when caller options and metadata reference stored items', async () => {
    const { model, bodies } = await withResponses(streamResponse(textFrames('Ok')));
    await generateText({
      model,
      maxRetries: 0,
      providerOptions: {
        openai: { store: true, conversation: 'conv_old', previousResponseId: 'resp_old' },
      },
      messages: [
        { role: 'user', content: 'First' },
        {
          role: 'assistant',
          content: [
            {
              type: 'reasoning',
              text: 'Summary',
              providerOptions: {
                openai: { itemId: 'rs_old', reasoningEncryptedContent: 'ciphertext' },
              },
            },
            {
              type: 'text',
              text: 'Previous answer',
              providerOptions: { openai: { itemId: 'msg_old' } },
            },
          ],
        },
        { role: 'user', content: 'Next' },
      ],
    });
    const { input } = bodies()[0];
    expect(input).toContainEqual({
      type: 'reasoning',
      encrypted_content: 'ciphertext',
      summary: [{ type: 'summary_text', text: 'Summary' }],
    });
    expect(input).toContainEqual({
      role: 'assistant',
      content: [{ type: 'output_text', text: 'Previous answer' }],
    });
    expect(input.every((item: { type?: string }) => item.type !== 'item_reference')).toBe(true);
  });

  it('uses separate deadlines for discovery and inference while retaining cancellation on account changes', async () => {
    const deadlines: AbortController[] = [];
    const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const controller = new AbortController();
      deadlines.push(controller);
      return controller.signal;
    });
    try {
      const { model, controller, posts } = await withResponses(streamResponse(textFrames('Ok')));
      expect(deadlines.length).toBeGreaterThan(0);
      deadlines[0]!.abort();
      expect((await generateText({ model, prompt: 'Hi', maxRetries: 0 })).text).toBe('Ok');
      expect(deadlines.length).toBeGreaterThan(1);
      const signal = posts()[0]![1]?.signal;
      expect(signal?.aborted).toBe(false);
      controller.abort();
      expect(signal?.aborted).toBe(true);
      await expect(generateText({ model, prompt: 'Again', maxRetries: 0 })).rejects.toThrow();
      expect(posts()).toHaveLength(1);
    } finally {
      deadline.mockRestore();
    }
  });

  it('renews a rejected bearer once for the same account; a named direct-policy rejection is final', async () => {
    const { model, posts, access } = await withResponses(
      Response.json({ detail: 'expired' }, { status: 401 }),
      streamResponse(textFrames('renewed')),
      Response.json(
        { error: { code: 'subscription_sharing_invalid_user', message: 'declined' } },
        { status: 401 },
      ),
    );
    expect((await generateText({ model, prompt: 'First', maxRetries: 0 })).text).toBe('renewed');
    expect(new Headers(posts()[1]![1]?.headers).get('authorization')).toBe('Bearer renewed');
    expect(access.mock.calls).toContainEqual(['account', true, 'initial-token']);
    await expect(generateText({ model, prompt: 'Second', maxRetries: 0 })).rejects.toMatchObject({
      statusCode: 401,
      code: 'subscription_sharing_invalid_user',
    });
    expect(posts()).toHaveLength(3);
  });

  it('rejects unsupported hosted tools and audio/video before sending inference', async () => {
    const { model, posts } = await withResponses();
    await expect(
      model.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Draw' }] }],
        tools: [{ type: 'provider', id: 'openai.image_generation', name: 'draw', args: {} }],
      }),
    ).rejects.toThrow(/image_generation/);
    for (const mediaType of ['audio/wav', 'video/mp4']) {
      await expect(
        generateText({
          model,
          maxRetries: 0,
          messages: [
            { role: 'user', content: [{ type: 'file', mediaType, data: new Uint8Array([0, 1]) }] },
          ],
        }),
      ).rejects.toThrow(new RegExp(mediaType));
    }
    expect(posts()).toHaveLength(0);
  });

  it('accepts native image and document inputs and rejects a Files API identifier', async () => {
    const { model, bodies, posts } = await withResponses(streamResponse(textFrames('Read')));
    await model.doGenerate({
      prompt: [
        {
          role: 'user',
          content: [
            {
              type: 'file',
              mediaType: 'image/png',
              data: { type: 'url', url: new URL('https://example.org/diagram.png') },
            },
            {
              type: 'file',
              mediaType: 'application/pdf',
              filename: 'course.pdf',
              data: { type: 'data', data: 'JVBERg==' },
            },
          ],
        },
      ],
    });
    expect(bodies()[0].input[0].content).toMatchObject([
      { type: 'input_image', image_url: 'https://example.org/diagram.png' },
      {
        type: 'input_file',
        filename: 'course.pdf',
        file_data: 'data:application/pdf;base64,JVBERg==',
      },
    ]);
    await expect(
      model.doGenerate({
        prompt: [
          {
            role: 'user',
            content: [
              {
                type: 'file',
                mediaType: 'application/pdf',
                data: { type: 'data', data: 'file-abc' },
              },
            ],
          },
        ],
      }),
    ).rejects.toThrow(/Files API/);
    expect(posts()).toHaveLength(1);
  });

  it.each([
    ['subscription_sharing_usage_limit_exceeded', true],
    ['rate_limit_exceeded', false],
  ] as const)('identifies %s in an SSE error before any output', async (code, quota) => {
    const { model } = await withResponses(
      streamResponse([
        { type: 'error', code, message: 'upstream detail', param: 'model', sequence_number: 0 },
      ]),
    );
    const result = streamText({ model, prompt: 'First', maxRetries: 0, onError: () => {} });
    const errors = [];
    for await (const part of result.fullStream) if (part.type === 'error') errors.push(part.error);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      statusCode: 429,
      code,
      param: 'model',
      upstreamStatus: 200,
      requestId: 'req-1',
    });
    expect(isUpstreamQuotaExhausted(errors[0])).toBe(quota);
  });

  it.each(['subscription_sharing_usage_limit_exceeded', 'subscription_sharing_usage_unavailable'])(
    'preserves %s from HTTP and from a failure after partial streamed text',
    async (code) => {
      const quota = code === 'subscription_sharing_usage_limit_exceeded';
      const statusCode = quota ? 429 : 503;
      const error = { code, message: 'provider diagnostic', param: 'model' };
      const { model } = await withResponses(
        Response.json({ error }, { status: statusCode, headers: { 'x-request-id': 'req-1' } }),
        streamResponse([
          ...textFrames('partial').slice(0, -1),
          { type: 'response.failed', sequence_number: 5, response: { error } },
        ]),
      );
      const httpError = await generateText({ model, prompt: 'First', maxRetries: 0 }).catch(
        (error: unknown) => error,
      );
      const result = streamText({ model, prompt: 'Second', maxRetries: 0, onError: () => {} });
      const errors: unknown[] = [];
      const deltas: string[] = [];
      for await (const part of result.fullStream) {
        if (part.type === 'error') errors.push(part.error);
        if (part.type === 'text-delta') deltas.push(part.text);
      }
      expect(deltas.join('')).toBe('partial');
      expect(errors).toHaveLength(1);
      for (const failure of [httpError, errors[0]]) {
        expect(failure).toMatchObject({ statusCode, code, param: 'model', requestId: 'req-1' });
        expect(isUpstreamQuotaExhausted(failure)).toBe(quota);
        if (quota) expect(String(failure)).toContain('https://chatgpt.com/settings/usage');
      }
    },
  );

  it.each([
    ['interrupted', []],
    [
      'incomplete',
      [
        {
          type: 'response.incomplete',
          response: {
            ...response,
            status: 'incomplete',
            incomplete_details: { reason: 'max_output_tokens' },
          },
        },
      ],
    ],
  ] as const)('rejects %s streams in generated and streamed calls', async (_name, end) => {
    const events = [...textFrames('unfinished').slice(0, -1), ...end];
    const { model } = await withResponses(streamResponse(events), streamResponse(events));
    await expect(generateText({ model, maxRetries: 0, prompt: 'First' })).rejects.toThrow(
      /complet|interrupt/i,
    );
    const result = streamText({ model, maxRetries: 0, prompt: 'Second', onError: () => {} });
    const errors = [];
    for await (const part of result.fullStream) if (part.type === 'error') errors.push(part.error);
    expect(errors).toHaveLength(1);
    expect(await result.finishReason).toBe('error');
  });
});
