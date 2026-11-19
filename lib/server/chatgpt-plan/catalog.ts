import { CHATGPT_PLAN_LIMIT } from '@/lib/ai/chatgpt-plan';
import { upstreamHttpStatus, upstreamQuotaCode } from '@/lib/server/llm-error-response';
import type { ModelCatalogError } from '@/lib/server/model-config/settings';
import type { ModelInfo } from '@/lib/types/provider';
import { chatGPTPlanUnavailableReason } from './deployment';
import type { ChatGPTPlanStatus } from './session';

interface PlanCatalog {
  available: boolean;
  connected: boolean;
  models: ModelInfo[];
  catalogError?: ModelCatalogError;
}

function accountIssue(status: ChatGPTPlanStatus): ModelCatalogError | undefined {
  if (status.planPermission === 'required') return 'permission';
  if (!status.connected && status.activeAccountId) return 'expired';
}

function discoveryIssue(error: unknown): ModelCatalogError {
  if (upstreamQuotaCode(error) === CHATGPT_PLAN_LIMIT) return 'limit';
  if (
    error instanceof Error &&
    'code' in error &&
    error.code === 'chatpass_v2_scope_not_authorized'
  )
    return 'permission';
  switch (upstreamHttpStatus(error)) {
    case 401:
      return 'expired';
    case 403:
      return 'forbidden';
    case 429:
      return 'rateLimited';
    default:
      return 'serviceUnavailable';
  }
}

/** A temporary catalog failure leaves the user's registration available for retry. */
export async function chatGPTPlanCatalog(): Promise<PlanCatalog> {
  if (chatGPTPlanUnavailableReason()) return { available: false, connected: false, models: [] };
  try {
    const { getChatGPTPlanSession } = await import('./session');
    const session = getChatGPTPlanSession();
    const status = await session.status();
    if (!status.connected) {
      return { available: true, connected: false, models: [], catalogError: accountIssue(status) };
    }
    try {
      const { listChatGPTPlanModels } = await import('./models');
      return { available: true, connected: true, models: await listChatGPTPlanModels(session) };
    } catch (error) {
      // Discovery may renew the grant or find that it was revoked.
      const current = await session.status();
      return {
        available: true,
        connected: current.connected,
        models: [],
        catalogError: accountIssue(current) ?? discoveryIssue(error),
      };
    }
  } catch {
    return { available: true, connected: false, models: [], catalogError: 'serviceUnavailable' };
  }
}
