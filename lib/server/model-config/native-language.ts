import type { ResolvedModel } from '@/lib/server/resolve-model';
import type { ModelServiceTier, ThinkingConfig } from '@/lib/types/provider';
import type { ModelLogicalSession } from './request-context';
import { resolveCodexLanguageModel } from './codex';
import { attachModelFallback } from '@/lib/ai/model-fallbacks';
import { chatGPTPlanUnavailableReason } from '@/lib/server/chatgpt-plan/deployment';

/** Composition root for language providers authenticated by a server account. */
export async function resolveNativeLanguageModel(params: {
  providerId: string;
  modelId: string;
  thinkingConfig?: ThinkingConfig;
  serviceTier?: ModelServiceTier;
  logicalSession?: ModelLogicalSession;
  serverManaged: boolean;
}): Promise<ResolvedModel | null> {
  if (params.providerId === 'openai-codex') return resolveCodexLanguageModel(params);
  if (params.providerId !== 'chatgpt-plan') return null;
  const reason = chatGPTPlanUnavailableReason();
  if (reason) throw new Error(`ChatGPT plan is unavailable (${reason})`);
  const { getChatGPTPlanSession } = await import('@/lib/server/chatgpt-plan/session');
  const { resolveChatGPTPlanModel } = await import('@/lib/server/chatgpt-plan/models');
  const { model, modelInfo } = await resolveChatGPTPlanModel(
    getChatGPTPlanSession(),
    params.modelId,
  );
  attachModelFallback(model, async () => null);
  return {
    model,
    modelInfo,
    modelString: `chatgpt-plan:${params.modelId}`,
    providerId: params.providerId,
    modelId: params.modelId,
    apiKey: '',
    thinkingConfig: params.thinkingConfig,
    serverManaged: params.serverManaged,
  };
}
