// @vitest-environment jsdom

import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatGPTPlanSettings } from '@/components/settings/chatgpt-plan-settings';
import { ModelServicesPanel } from '@/components/settings/model-services';
import { SlotPicker } from '@/components/settings/models/slot-picker';
import { UsageDashboard } from '@/components/settings/usage-dashboard';
import { llmPickerGroups } from '@/components/settings/use-llm-picker-groups';
import {
  modelSettingsClient,
  type ApplyChange,
  type PresetView,
} from '@/lib/model-settings/client';
import { entryConfigured, serviceEntries } from '@/lib/model-settings/services';
import {
  compatiblePreset,
  makeView,
  withLlm,
  withSlots,
  workspaceProvider,
} from '../model-settings/fixtures';

vi.mock('@/lib/hooks/use-theme', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));

vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? [key, ...Object.values(values)].join('|') : key,
    locale: 'en-US',
  }),
}));

const ID = 'chatgpt-plan';
const AUTH = '/api/chatgpt-plan/auth';
const LOGIN = AUTH + '/login';
const PREFIX = 'settings.chatgptPlan.';
const preset: PresetView = {
  ...compatiblePreset,
  id: ID,
  name: 'ChatGPT Plan (Preview)',
  customEndpoint: false,
  capabilities: {
    chat: {
      registryId: ID,
      models: [
        { id: 'model-a', name: 'Model A' },
        { id: 'model-b', name: 'Model B' },
      ],
    },
  },
};
const view = withSlots(withLlm(makeView({ presets: [preset] })), {
  llm: { assignment: { model: 'existing:text', fallback: 'api:paid' } },
});
const accounts = [
  { id: 'reg-1', label: 'user@example.test · Personal' },
  { id: 'reg-2', label: 'user@example.test · Work' },
];
const signedIn = { available: true, connected: true, accounts, activeAccountId: 'reg-1' };
type Status = {
  available: boolean;
  connected: boolean;
  reason?: string;
  planPermission?: 'required';
  verificationPending?: boolean;
  accounts?: typeof accounts;
  activeAccountId?: string;
};
let auth: Status;
let storedView = view;
let attempt: 'idle' | 'pending' | 'failed' | 'complete';
let consentAccount: string | undefined;
let revoked: boolean;
let verifyStatus: number;
let verifyReason: string | undefined;
let root: Root;
const fetchMock = vi.fn<typeof fetch>();
const popup = { opener: {}, location: { replace: vi.fn() }, close: vi.fn() };
const apply = vi.fn<ApplyChange>();

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  Element.prototype.scrollIntoView ??= () => {};
  localStorage.clear();
  auth = { available: true, connected: false };
  attempt = 'idle';
  revoked = true;
  consentAccount = undefined;
  verifyStatus = 200;
  verifyReason = undefined;
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  storedView = view;
  vi.spyOn(modelSettingsClient, 'load').mockImplementation(async () => ({
    phase: 'ready',
    view: storedView,
  }));
  apply.mockImplementation(async (change) => {
    if (change.kind === 'provider')
      storedView = {
        ...storedView,
        providers: [
          ...storedView.providers,
          { ...workspaceProvider(change.id, preset), connected: true },
        ],
      };
    return { ok: true, view: storedView };
  });
  fetchMock.mockImplementation(async (input, init) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    if (path === AUTH && method === 'GET') return Response.json(auth);
    if (path === LOGIN && method === 'GET')
      return Response.json({
        status: attempt,
        ...(attempt === 'failed' && consentAccount
          ? { reason: 'plan_permission_required', accountId: consentAccount }
          : {}),
      });
    if (path === LOGIN && method === 'POST') {
      attempt = 'pending';
      return Response.json({ authorizationUrl: 'https://auth.openai.com/mock' });
    }
    if (path === LOGIN && method === 'DELETE') {
      attempt = 'idle';
      return Response.json({ cancelled: true });
    }
    if (path === AUTH && method === 'DELETE') {
      auth = { ...auth, connected: false, activeAccountId: undefined };
      attempt = 'idle';
      return Response.json({ revoked });
    }
    if (path === '/api/verify-model')
      return Response.json({ reason: verifyReason }, { status: verifyStatus });
    throw new Error('Unexpected request: ' + path);
  });
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const render = async (element: ReactElement) => {
  await act(async () => root.render(element));
};
const panel = async (source = view) => {
  storedView = source;
  const entry = serviceEntries(source, 'chat', [ID]).find((item) => item.registryId === ID)!;
  await render(createElement(ChatGPTPlanSettings, { view: source, entry, apply }));
};
const button = (label: string) => {
  const found = [...document.querySelectorAll('button')].find((el) =>
    el.textContent?.includes(label),
  );
  if (!found) throw new Error('Missing button ' + label);
  return found;
};
const click = async (label: string) => {
  await act(async () => button(label).click());
};
const choose = async (value: string) => {
  const select = [...document.querySelectorAll('select')].find((el) =>
    [...el.options].some((item) => item.value === value),
  )!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
};
const jsonBodies = (path: string) =>
  fetchMock.mock.calls
    .filter(([input, init]) => input === path && init?.method === 'POST')
    .map(([, init]) => JSON.parse(String(init?.body)));
const advancePoll = async () => {
  await act(async () => vi.advanceTimersByTimeAsync(1000));
};
const usage = () =>
  document.querySelector<HTMLAnchorElement>('a[href="https://chatgpt.com/settings/usage"]');

describe('ChatGPT plan preview in model settings', () => {
  it.each([
    undefined,
    'permission',
    'expired',
    'forbidden',
    'limit',
    'rateLimited',
    'serviceUnavailable',
  ] as const)(
    'shows the discovery result %s and promotes usage settings only for an explicit quota limit',
    async (catalogError) => {
      auth = signedIn;
      localStorage.setItem('openmaic:chatgpt-plan:welcome:reg-1', '1');
      const empty = {
        ...preset,
        capabilities: { chat: { registryId: ID, models: [], catalogError } },
      };
      await panel({ ...view, presets: [empty] });
      expect(document.body.textContent).toContain(PREFIX + (catalogError ?? 'noModels'));
      if (catalogError) expect(document.body.textContent).not.toContain(PREFIX + 'noModels');
      expect(usage()?.classList.contains('bg-primary')).toBe(catalogError === 'limit');
      expect(jsonBodies('/api/verify-model')).toHaveLength(0);
    },
  );

  it('shows the separate provider from Model Services only if the installation offers it or it is already saved', async () => {
    const services = (offered: boolean) =>
      createElement(ModelServicesPanel, {
        view: makeView({ presets: offered ? [preset] : [] }),
        apply,
        tab: 'providers',
        onTabChange: () => {},
      });
    await render(services(false));
    expect(document.body.textContent).not.toContain('ChatGPT Plan (Preview)');
    await render(services(true));
    await click('ChatGPT Plan (Preview)');
    expect(button(PREFIX + 'continue').hasAttribute('data-oai-siwc-button')).toBe(true);
    expect(document.querySelector('input[type="password"]')).toBeNull();
    const saved = { ...workspaceProvider('local-plan', preset), connected: false };
    const [entry] = serviceEntries(makeView({ presets: [], providers: [saved] }), 'chat', [ID]);
    expect(entry.id).toBe('local-plan');
    expect(entryConfigured(entry, false)).toBe(false);
  });

  it('preserves an existing custom provider with the same ID as the preview', () => {
    const api = workspaceProvider(ID, compatiblePreset);
    const entries = serviceEntries(makeView({ presets: [preset], providers: [api] }), 'chat', [ID]);
    expect(entries.map(({ id, registryId }) => [id, registryId])).toEqual([
      [ID, 'openai-compatible'],
      [ID + '-2', ID],
    ]);
  });

  it.each(['disabled', 'single-user', 'loopback', 'hosted', 'storage', 'access-code'])(
    'explains %s without offering a sign-in or a test',
    async (reason) => {
      auth = { available: false, connected: false, reason };
      await panel();
      expect(document.body.textContent).toContain(PREFIX + 'unavailable.' + reason);
      expect(document.querySelector('[data-oai-siwc-button]')).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('signs in with the browser, confirms plan usage once and keeps the current model and fallback', async () => {
    await panel();
    await click(PREFIX + 'continue');
    expect(jsonBodies(LOGIN)).toEqual([{}]);
    expect(popup.location.replace).toHaveBeenCalledWith('https://auth.openai.com/mock');
    expect(document.body.textContent).toContain('settings.codexOAuth.waiting');
    auth = signedIn;
    attempt = 'complete';
    await advancePoll();
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
      PREFIX + 'welcome',
    );
    await click(PREFIX + 'gotIt');
    expect(document.body.textContent).toContain(accounts[0].label);
    expect(usage()).toBeTruthy();
    expect(apply.mock.calls.map(([change]) => change)).toEqual([
      { kind: 'provider', id: ID, preset: ID },
    ]);

    await click('settings.codexOAuth.signOut');
    await choose('reg-1');
    await click(PREFIX + 'continue');
    auth = signedIn;
    attempt = 'complete';
    await advancePoll();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(apply.mock.calls.map(([change]) => change)).toEqual([
      { kind: 'provider', id: ID, preset: ID },
    ]);
  });

  it('does not recreate a removed provider when reopening a completed login', async () => {
    auth = signedIn;
    attempt = 'complete';
    await panel();
    expect(apply).not.toHaveBeenCalled();
  });

  it('retries adding the connected provider without starting another login or changing the default', async () => {
    apply.mockResolvedValueOnce({
      ok: false,
      reason: 'conflict',
      message: 'Workspace changed',
      view,
    });
    await panel();
    await click(PREFIX + 'continue');
    auth = signedIn;
    attempt = 'complete';
    await advancePoll();
    await click(PREFIX + 'gotIt');
    expect(document.body.textContent).toContain(PREFIX + 'saveFailed');
    await click('common.retry');
    expect(document.body.textContent).not.toContain(PREFIX + 'saveFailed');
    expect(jsonBodies(LOGIN)).toEqual([{}]);
    expect(apply.mock.calls.map(([change]) => change.kind)).toEqual(['provider', 'provider']);
  });

  it.each(['reg-2', 'new'])(
    'uses the chosen registration %s and leaves the old account active until authorization completes',
    async (choice) => {
      auth = signedIn;
      await panel();
      await click(PREFIX + 'gotIt');
      await choose(choice);
      await click(PREFIX + 'continue');
      expect(jsonBodies(LOGIN)).toEqual([{ accountId: choice }]);
      expect(document.body.textContent).toContain(PREFIX + 'activeAccount|' + accounts[0].label);
      await click('settings.codexOAuth.cancel');
      expect(
        fetchMock.mock.calls.some(([url, init]) => url === LOGIN && init?.method === 'DELETE'),
      ).toBe(true);
      expect(document.body.textContent).not.toContain('settings.codexOAuth.waiting');
      expect(apply).not.toHaveBeenCalled();
    },
  );

  it('shows the permission action for verified identity without plan access', async () => {
    auth = { ...signedIn, connected: false, planPermission: 'required' };
    await panel();
    expect(document.body.textContent).toContain(PREFIX + 'permission');
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(document.body.textContent).not.toContain('settings.testConnection');
    await click(PREFIX + 'continue');
    expect(jsonBodies(LOGIN)).toEqual([{ accountId: 'reg-1' }]);
  });

  it('offers the new account for consent while keeping the previous account active', async () => {
    auth = signedIn;
    await panel();
    await click(PREFIX + 'gotIt');
    await choose('new');
    await click(PREFIX + 'continue');
    attempt = 'failed';
    consentAccount = 'reg-2';
    await advancePoll();
    expect(document.body.textContent).toContain(PREFIX + 'permission');
    expect(document.body.textContent).toContain(PREFIX + 'activeAccount|' + accounts[0].label);
    expect(document.querySelector('select')?.value).toBe('reg-2');
    await click(PREFIX + 'continue');
    expect(jsonBodies(LOGIN)).toEqual([{ accountId: 'new' }, { accountId: 'reg-2' }]);
  });

  it('retries a pending credential verification without starting another login', async () => {
    auth = { ...signedIn, verificationPending: true };
    await panel();
    expect(document.body.textContent).toContain(PREFIX + 'serviceUnavailable');
    expect(document.body.textContent).not.toContain(PREFIX + 'expired');
    expect(document.body.textContent).not.toContain('settings.testConnection');
    auth = signedIn;
    await click('common.retry');
    await click(PREFIX + 'gotIt');
    expect(button('settings.testConnection')).toBeTruthy();
    expect(jsonBodies(LOGIN)).toEqual([]);
  });

  it('does not start a server sign-in when the browser blocks its window', async () => {
    vi.mocked(window.open).mockReturnValue(null);
    await panel();
    await click(PREFIX + 'continue');
    expect(document.body.textContent).toContain(PREFIX + 'popupBlocked');
    expect(jsonBodies(LOGIN)).toEqual([]);
  });

  it('removes local model actions and offers account management if remote sign-out is unconfirmed', async () => {
    auth = signedIn;
    revoked = false;
    await panel();
    await click(PREFIX + 'gotIt');
    await click('settings.codexOAuth.signOut');
    expect(document.body.textContent).toContain(PREFIX + 'revocationUnconfirmed');
    expect(document.body.textContent).not.toContain('settings.testConnection');
    expect(usage()).toBeTruthy();
    expect(apply).not.toHaveBeenCalled();
  });

  it.each([
    [200, 'settings.connectionSuccess'],
    [401, PREFIX + 'expired'],
    [403, PREFIX + 'forbidden'],
    [429, PREFIX + 'rateLimited'],
    [503, PREFIX + 'serviceUnavailable'],
  ] as const)(
    'verifies the chosen live model without saving a slot and explains HTTP %s',
    async (status, message) => {
      auth = signedIn;
      verifyStatus = status;
      verifyReason = status === 429 ? 'rate_limited' : undefined;
      await panel();
      await click(PREFIX + 'gotIt');
      await choose('model-b');
      await click('settings.testConnection');
      expect(jsonBodies('/api/verify-model')).toEqual([
        { account: 'chatgpt-plan', modelId: 'model-b' },
      ]);
      expect(document.body.textContent).toContain(message);
      if (status === 429) expect(usage()?.className).not.toContain('bg-primary');
      expect(apply).not.toHaveBeenCalled();
    },
  );

  it('makes usage settings the primary action when the plan or app quota is exhausted', async () => {
    auth = signedIn;
    verifyStatus = 429;
    verifyReason = 'subscription_sharing_usage_limit_exceeded';
    await panel();
    await click(PREFIX + 'gotIt');
    await click('settings.testConnection');
    expect(document.body.textContent).toContain(PREFIX + 'limit');
    expect(usage()?.className).toContain('bg-primary');
  });

  it.each([
    ['chatgpt-plan:model-a', 'llm', true],
    ['openai:chatgpt-plan:model-a', 'llm', false],
    ['openai-codex:model-a', 'llm', false],
    ['chatgpt-plan:model-a', 'image', false],
  ] as const)(
    'shows usage management for a %s %s usage record: %s',
    async (key, kind, expected) => {
      const bucket = {
        key,
        kind,
        unit: kind === 'llm' ? 'token' : 'image',
        requests: 1,
        totalTokens: 20,
        quantity: 1,
      };
      fetchMock.mockResolvedValueOnce(
        Response.json({
          totals: { requests: 1, llmTokens: 20 },
          byModel: [bucket],
          byKind: [bucket],
          byDay: [],
        }),
      );
      await render(createElement(UsageDashboard));
      expect(usage() !== null).toBe(expected);
    },
  );

  it('only changes the default on explicit selection and drops a previous API-key fallback', async () => {
    auth = signedIn;
    const saved = { ...workspaceProvider('teaching', preset), connected: true };
    const configured = { ...view, providers: [saved] };
    await panel(configured);
    await click(PREFIX + 'gotIt');
    await choose('model-b');
    await click('settings.testConnection');
    expect(jsonBodies('/api/verify-model')).toEqual([{ provider: 'teaching', model: 'model-b' }]);
    await click(PREFIX + 'useDefault');
    expect(apply.mock.calls.map(([change]) => change)).toEqual([
      { kind: 'slots', set: { llm: 'teaching:model-b' } },
    ]);
    expect(llmPickerGroups(configured)[0]).toMatchObject({ id: 'teaching', usesChatGPTPlan: true });
  });

  it('only offers catalogued models in the course selector and links an active plan to usage settings', async () => {
    const configured = {
      ...view,
      providers: [{ ...workspaceProvider('teaching', preset), connected: true }],
    };
    const slot = configured.slots.find((item) => item.slot === 'llm')!;
    if (slot.effective.status !== 'assigned')
      throw new Error('Fixture must have an assigned model');
    const selected = {
      ...slot,
      assignment: 'teaching:model-a',
      effective: { ...slot.effective, registryId: ID, providerId: 'teaching', modelId: 'model-a' },
    };
    await render(
      createElement(SlotPicker, {
        view: configured,
        slot: selected,
        apply,
        onDone: () => {},
        t: (key: string) => key,
      }),
    );
    expect(usage()).toBeTruthy();
    expect(document.body.textContent).toContain(PREFIX + 'inUse');
    expect(document.body.textContent).not.toContain('settings.modelSettings.picker.fallback');

    const noModels = { ...preset, capabilities: { chat: { registryId: ID, models: [] } } };
    await render(
      createElement(SlotPicker, {
        view: { ...view, providers: [workspaceProvider('teaching', noModels)] },
        slot,
        apply,
        onDone: () => {},
        t: (key: string) => key,
      }),
    );
    expect(document.querySelector('input')).toBeNull();
  });
});
