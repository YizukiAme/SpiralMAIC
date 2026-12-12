import { withAccessCode } from '@/lib/server/with-access-code';
/**
 * Image Generation API
 *
 * Generates an image from a text prompt using the specified provider.
 * Called by the client during media generation after slides are produced.
 *
 * POST /api/generate/image
 *
 * Body: { prompt, negativePrompt?, width?, height?, aspectRatio?, style? }
 * Response: { success: boolean, result?: ImageGenerationResult, error?: string }
 */
import { modelAuthorizationResponse } from '@/lib/server/api-response';

import { NextRequest } from 'next/server';
import type { ImageGenerationOptions } from '@/lib/media/types';
import { createLogger } from '@/lib/logger';
import { apiError, apiSuccess, type ApiErrorCode } from '@/lib/server/api-response';
import {
  mediaResolutionResponse,
  resolveMediaSlot,
  type MediaConnection,
} from '@/lib/server/model-config/media';
import { requestWorkspaceId } from '@/lib/server/model-config/runtime';
import { StepRefusal } from '@/lib/server/generation/steps/context';
import { generateImageStep, type ImageRefusal } from '@/lib/server/generation/steps/image';

import {
  nativeImageProviderFor,
  nativeImageErrorResponse,
  type NativeImageProvider,
} from '@/lib/server/image-provider-adapters';
const log = createLogger('ImageGeneration API');

const REFUSAL_RESPONSES: Record<ImageRefusal, [ApiErrorCode, number]> = {
  'missing-api-key': ['MISSING_API_KEY', 401],
  'missing-model': ['MISSING_MODEL', 400],
  'invalid-options': ['INVALID_REQUEST', 400],
};

async function POSTHandler(request: NextRequest) {
  let nativeProvider: NativeImageProvider | undefined;
  try {
    const body = (await request.json()) as ImageGenerationOptions;

    if (!body.prompt) {
      return apiError('MISSING_REQUIRED_FIELD', 400, 'Missing prompt');
    }

    let connection: MediaConnection;
    try {
      connection = await resolveMediaSlot('image', {
        workspaceId: await requestWorkspaceId(request),
      });
    } catch (error) {
      const refused = mediaResolutionResponse(error, 'Image generation');
      if (refused) return refused;
      throw error;
    }
    // A diagnostic request may require a particular saved slot before spending quota.
    const expectedProvider = request.headers.get('x-openmaic-expected-provider');
    const expectedModel = request.headers.get('x-openmaic-expected-model');
    if (
      (expectedProvider !== null || expectedModel !== null) &&
      (expectedProvider !== connection.providerId || expectedModel !== connection.modelId)
    ) {
      return apiError(
        'INVALID_REQUEST',
        400,
        'The configured image slot does not match the expected provider and model',
      );
    }
    nativeProvider = nativeImageProviderFor(connection.providerId);
    let result;
    try {
      result = await generateImageStep(
        {
          options: body,
          connection,
        },
        { log, signal: request.signal },
      );
    } catch (error) {
      if (!(error instanceof StepRefusal)) throw error;
      const [code, status] = REFUSAL_RESPONSES[error.reason as ImageRefusal];
      return apiError(code, status, error.message);
    }

    return apiSuccess({ result });
  } catch (error) {
    const authorization = modelAuthorizationResponse(error);
    if (authorization) return authorization;
    const nativeResponse = nativeProvider?.errorResponse(error) ?? nativeImageErrorResponse(error);
    if (nativeResponse) return nativeResponse;
    const message = error instanceof Error ? error.message : String(error);
    // The provider's error text is logged only; the caller gets a fixed message
    // so an upstream body never reaches the response.
    // Detect content safety filter rejections (e.g. Seedream OutputImageSensitiveContentDetected)
    if (message.includes('SensitiveContent') || message.includes('sensitive information')) {
      log.warn(`Image blocked by content safety filter: ${message}`);
      return apiError(
        'CONTENT_SENSITIVE',
        400,
        'The image provider rejected this prompt under its content safety policy',
      );
    }
    log.error(`Image generation failed: ${message}`, error);
    return apiError('INTERNAL_ERROR', 500, 'Image generation failed');
  }
}

export const POST = withAccessCode(POSTHandler);
