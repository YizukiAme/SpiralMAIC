import { catalogueModel, type CatalogueModel } from '@/lib/config/provider-presets';
import { chatGPTPlanCatalog } from '@/lib/server/chatgpt-plan/catalog';
import {
  getCodexNativeImageProvider,
  getCodexNativeServerProvider,
} from '@/lib/server/codex/server-provider';
import type { CapabilityModels, ModelCatalogError, ModelSettingsView } from './settings';

/** Overlay live catalogs on the response. The workspace only saves the user's selection. */
export async function withAccountModelSettings(
  view: ModelSettingsView,
): Promise<ModelSettingsView> {
  const [text, plan] = await Promise.all([
    getCodexNativeServerProvider().catch(() => null),
    chatGPTPlanCatalog(),
  ]);
  // Legacy Codex text discovery can clear its credentials; check its image grant afterwards.
  const image = await getCodexNativeImageProvider().catch(() => null);
  const catalogs: Record<
    string,
    {
      connected: boolean;
      models: CatalogueModel[];
      unavailable: string;
      catalogError?: ModelCatalogError;
    }
  > = {
    'openai-codex': {
      connected: !!text,
      models: (text?.modelCatalog ?? []).map((model) =>
        catalogueModel('chat', 'openai-codex', model.id, model),
      ),
      unavailable: 'Reconnect Codex to use this model',
    },
    'codex-image': {
      connected: !!image,
      models: (image?.models ?? []).map((id) => catalogueModel('image', 'codex-image', id)),
      unavailable: 'Reconnect Codex to use this model',
    },
    'chatgpt-plan': {
      connected: plan.connected,
      catalogError: plan.catalogError,
      models: plan.models.map((model) => catalogueModel('chat', 'chatgpt-plan', model.id, model)),
      unavailable: 'Check the ChatGPT plan connection and choose an available model',
    },
  };

  const capabilities = (current: CapabilityModels) => {
    const next = { ...current };
    for (const kind of ['chat', 'image'] as const) {
      const entry = current[kind];
      const catalog = entry?.registryId && catalogs[entry.registryId];
      if (entry && catalog)
        next[kind] = { ...entry, models: catalog.models, catalogError: catalog.catalogError };
    }
    return next;
  };
  return {
    ...view,
    slots: view.slots.map((slot) => {
      const target = slot.effective;
      if (target.status !== 'assigned') return slot;
      const catalog = catalogs[target.registryId];
      return catalog && !catalog.models.some((model) => model.id === target.modelId)
        ? { ...slot, effective: { status: 'invalid' as const, message: catalog.unavailable } }
        : slot;
    }),
    presets: view.presets
      .filter((preset) => preset.id !== 'chatgpt-plan' || plan.available)
      .map((preset) => ({ ...preset, capabilities: capabilities(preset.capabilities) })),
    providers: view.providers.map((provider) => {
      const catalog = catalogs[provider.preset];
      return {
        ...provider,
        capabilities: capabilities(provider.capabilities),
        ...(catalog ? { connected: catalog.connected } : {}),
      };
    }),
  };
}
