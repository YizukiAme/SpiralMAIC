import 'server-only';
import { z } from 'zod';
import type { ModelInfo } from '@/lib/types/provider';
import { readBoundedJson } from '../codex/bounded-json';
import {
  createChatGPTPlanModel,
  ChatGPTPlanRequestError,
  requestPlanEndpoint,
  type ChatGPTPlanAccess,
  type PlanGrant,
} from './transport';

const catalogSchema = z.object({ models: z.array(z.unknown()) });
const visibleModel = z.looseObject({
  visibility: z.literal('list'),
  slug: z.string().refine((slug) => !!slug.trim()),
});
const recent = new WeakMap<
  AbortSignal,
  { accountId: string; expires: number; models: Promise<ModelInfo[]> }
>();

async function readModels(session: ChatGPTPlanAccess, grant: PlanGrant): Promise<ModelInfo[]> {
  const { response, signal } = await requestPlanEndpoint(session, 'models', grant);
  const json = await readBoundedJson(response, signal);
  signal.throwIfAborted();
  const catalog = catalogSchema.safeParse(json.ok ? json.payload : undefined);
  if (!catalog.success) {
    throw new ChatGPTPlanRequestError(
      'OpenAI returned an invalid ChatGPT plan model catalog.',
      502,
      'invalid_catalog',
    );
  }
  const models: ModelInfo[] = [];
  for (const item of catalog.data.models) {
    const parsed = visibleModel.safeParse(item);
    if (!parsed.success) continue;
    const { slug, display_name, context_window, input_modalities, supports_parallel_tool_calls } =
      parsed.data;
    models.push({
      id: slug,
      name: typeof display_name === 'string' && display_name.trim() ? display_name : slug,
      ...(typeof context_window === 'number' &&
      Number.isSafeInteger(context_window) &&
      context_window > 0
        ? { contextWindow: context_window }
        : {}),
      capabilities: {
        streaming: true,
        ...(supports_parallel_tool_calls === true ? { tools: true } : {}),
        ...(Array.isArray(input_modalities) && input_modalities.includes('image')
          ? { vision: true }
          : {}),
      },
      source: 'probed',
    });
  }
  return models;
}

async function catalog(session: ChatGPTPlanAccess) {
  const grant = await session.access();
  const { accountId, signal } = grant;
  signal.throwIfAborted();
  // The session replaces this signal on account changes or reauthorization. Parallel course stages
  // can share one successful discovery without retaining a token or granting access across sessions.
  let entry = recent.get(signal);
  if (!entry || entry.accountId !== accountId || entry.expires <= Date.now()) {
    entry = { accountId, expires: Date.now() + 60_000, models: readModels(session, grant) };
    recent.set(signal, entry);
  }
  try {
    const models = await entry.models;
    signal.throwIfAborted();
    return { models, accountId, signal };
  } catch (error) {
    if (recent.get(signal) === entry) recent.delete(signal);
    throw error;
  }
}

export async function listChatGPTPlanModels(session: ChatGPTPlanAccess): Promise<ModelInfo[]> {
  return (await catalog(session)).models;
}

export async function resolveChatGPTPlanModel(session: ChatGPTPlanAccess, modelId: string) {
  const { models, accountId, signal } = await catalog(session);
  const modelInfo = models.find((entry) => entry.id === modelId);
  if (!modelInfo)
    throw new ChatGPTPlanRequestError(
      'This model is unavailable for the selected ChatGPT account.',
      400,
      'model_unavailable',
    );
  return { model: createChatGPTPlanModel(session, accountId, signal, modelId), modelInfo };
}
