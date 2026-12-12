import type { ModelLogicalSession } from '@/lib/server/model-config/request-context';
import type { NextRequest } from 'next/server';
import type { ModelWithInfo } from '@/lib/ai/providers';
import type { ModelServiceTier, ThinkingConfig } from '@/lib/types/provider';
import type { LlmStage } from '@/lib/server/model-routes';

export interface ResolvedModel extends ModelWithInfo {
  /** Original model string (e.g. "openai/gpt-4o-mini") */
  modelString: string;
  /** Resolved provider ID (e.g. "openai", "ollama") */
  providerId: string;
  /** Resolved model ID (e.g. "gpt-4o-mini") */
  modelId: string;
  /** Effective API key after server-side fallback resolution */
  apiKey: string;
  /** Effective base URL after server/client resolution */
  baseUrl?: string;
  /** Thinking configuration from the assigned slot. */
  thinkingConfig?: ThinkingConfig;
  serviceTier?: ModelServiceTier;
  /**
   * Whether the primary comes from deployment configuration and may arm an operator fallback.
   * Callers pass this through to callLLM's `fallbackOptions.serverManaged`.
   */
  serverManaged: boolean;
}

export interface ModelRequest {
  stage: LlmStage;
  serviceTier?: ModelServiceTier;
  logicalSession?: ModelLogicalSession;
  expectedResolvedModel?: ExpectedResolvedModel;
  requireToolCalling?: boolean;
  workspaceId?: string | null;
}

export async function resolveModel(params: ModelRequest): Promise<ResolvedModel> {
  const { resolveStageModel } = await import('@/lib/server/model-config/llm');
  const resolved = await resolveStageModel({
    serviceTier: params.serviceTier,
    logicalSession: params.logicalSession,
    stage: params.stage,
    workspaceId: params.workspaceId ?? null,
    requireToolCalling: params.requireToolCalling,
  });
  assertExpectedModel(resolved, params.expectedResolvedModel);
  return resolved;
}

export async function resolveModelFromRequest(
  req: NextRequest,
  stage: LlmStage,
  options: Pick<ModelRequest, 'logicalSession' | 'serviceTier'> = {},
): Promise<ResolvedModel> {
  const { requestWorkspaceId } = await import('@/lib/server/model-config/runtime');
  return resolveModel({
    stage,
    workspaceId: await requestWorkspaceId(req),
    logicalSession: options.logicalSession,
    serviceTier: options.serviceTier ?? normalizeServiceTier(req.headers.get('x-service-tier')),
    expectedResolvedModel: getExpectedResolvedModelFromHeaders(req),
  });
}

export interface ExpectedResolvedModel {
  providerId: string;
  modelId: string;
}

class ResolvedModelAssertionError extends Error {
  readonly code = 'RESOLVED_MODEL_MISMATCH';
  constructor() {
    super('Resolved model does not match the request assertion');
    this.name = 'ResolvedModelAssertionError';
  }
}

function assertExpectedModel(
  resolved: ExpectedResolvedModel,
  expected?: ExpectedResolvedModel,
): void {
  if (
    expected &&
    (expected.providerId !== resolved.providerId || expected.modelId !== resolved.modelId)
  ) {
    throw new ResolvedModelAssertionError();
  }
}

export function getExpectedResolvedModelFromHeaders(
  req: Pick<NextRequest, 'headers'>,
): ExpectedResolvedModel | undefined {
  const providerId = req.headers.get('x-openmaic-expected-provider');
  const modelId = req.headers.get('x-openmaic-expected-model');
  if (providerId === null && modelId === null) return undefined;
  if (!providerId || !modelId) throw new ResolvedModelAssertionError();
  return { providerId, modelId };
}

function normalizeServiceTier(value: unknown): ModelServiceTier | undefined {
  return value === 'priority' ? value : undefined;
}
