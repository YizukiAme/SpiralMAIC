'use client';

import { useEffect, useRef, useState } from 'react';
import {
  modelSettingsClient,
  type ApplyChange,
  type ModelSettingsView,
} from '@/lib/model-settings/client';
import { newProviderId } from '@/lib/model-settings/edit';
import type { ChatGPTPlanLoginStatus, ChatGPTPlanStatus } from '@/lib/server/chatgpt-plan/session';

const AUTH = '/api/chatgpt-plan/auth';
const LOGIN = `${AUTH}/login`;

type PlanSession = Partial<ChatGPTPlanStatus> & {
  available: boolean;
  connected: boolean;
  reason?: 'disabled' | 'single-user' | 'loopback' | 'hosted' | 'storage' | 'access-code';
};

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...options });
  if (!response.ok) throw new Error('ChatGPT plan request failed');
  return response.json() as Promise<T>;
}

// Course and home pickers list saved providers. Connecting makes its models
// available to pick without changing any current assignment or fallback.
async function addPlanToModelChoices(view: ModelSettingsView, apply: ApplyChange) {
  const id = 'chatgpt-plan';
  const hasProvider = (value: ModelSettingsView) => value.providers.some((p) => p.preset === id);
  if (!view.allowUserKeys || hasProvider(view) || !view.presets.some((p) => p.id === id))
    return true;
  const added = await apply({ kind: 'provider', id: newProviderId(view, id), preset: id }, view);
  return added.ok || (!!added.view && hasProvider(added.view));
}

/** Poll only an outstanding browser sign-in. Reopening settings resumes the same attempt. */
export function useChatGPTPlanSession(apply: ApplyChange) {
  const [auth, setAuth] = useState<PlanSession | null>(null);
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const [consentAccount, setConsentAccount] = useState<string>();
  const [revision, refresh] = useState(0);
  const popup = useRef<Window | null>(null);
  // Reading an already-completed login must not recreate a provider the user deleted.
  const connecting = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function poll() {
      const attempt = await request<ChatGPTPlanLoginStatus>(LOGIN, { signal });
      if (signal.aborted) return;
      setPending(attempt.status === 'pending');
      if (attempt.status === 'pending') {
        connecting.current = true;
        timer = window.setTimeout(() => void poll().catch(failed), 1000);
      } else {
        popup.current?.close();
        popup.current = null;
        const needsPermission = attempt.reason === 'plan_permission_required';
        setConsentAccount(needsPermission ? attempt.accountId : undefined);
        if (attempt.status === 'failed') {
          connecting.current = false;
          setNotice(
            needsPermission
              ? 'permission'
              : attempt.reason === 'temporarily_unavailable'
                ? 'serviceUnavailable'
                : 'signInFailed',
          );
        }
        if (attempt.status === 'complete' || attempt.status === 'failed') {
          // Do not offer the previous account's catalog while the new one loads.
          setBusy(true);
          const [current, settings] = await Promise.all([
            request<PlanSession>(AUTH, { signal }),
            modelSettingsClient.load({ fresh: true }),
          ]);
          if (signal.aborted) return;
          setAuth(current);
          if (settings.phase !== 'ready' || !settings.view) {
            setNotice('statusFailed');
          } else if (connecting.current && current.connected && !current.verificationPending) {
            const saved = await addPlanToModelChoices(settings.view, apply);
            if (signal.aborted) return;
            connecting.current = !saved;
            if (!saved) setNotice('saveFailed');
          }
        }
      }
      setBusy(false);
    }
    function failed() {
      if (signal.aborted) return;
      setNotice('statusFailed');
      setBusy(false);
    }
    void request<PlanSession>(AUTH, { signal })
      .then(async (current) => {
        if (signal.aborted) return;
        setAuth(current);
        if (current.available) await poll();
        else setBusy(false);
      })
      .catch(failed);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [revision, apply]);

  const reload = () => {
    setBusy(true);
    setNotice('');
    refresh((value) => value + 1);
  };

  const signIn = async (accountId?: string) => {
    const tab = window.open('about:blank', '_blank', 'popup,width=520,height=720');
    if (!tab) {
      setNotice('popupBlocked');
      return;
    }
    // Keep the authorization window independent of the app, including on its return.
    tab.opener = null;
    popup.current = tab;
    setBusy(true);
    setNotice('');
    try {
      const { authorizationUrl } = await request<{ authorizationUrl: string }>(LOGIN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId }),
      });
      tab.location.replace(authorizationUrl);
      connecting.current = true;
      setPending(true);
      reload();
    } catch {
      tab.close();
      popup.current = null;
      setNotice('signInFailed');
      setBusy(false);
    }
  };

  const cancel = async () => {
    setBusy(true);
    try {
      const response = await fetch(LOGIN, { method: 'DELETE' });
      if (!response.ok) throw new Error('Cancel failed');
      popup.current?.close();
      popup.current = null;
      connecting.current = false;
      setPending(false);
      reload();
    } catch {
      setNotice('statusFailed');
      setBusy(false);
    }
  };

  const signOut = async () => {
    setBusy(true);
    setNotice('');
    try {
      const { revoked } = await request<{ revoked: boolean }>(AUTH, { method: 'DELETE' });
      connecting.current = false;
      setAuth((current) => current && { ...current, connected: false, planPermission: undefined });
      refresh((value) => value + 1);
      void modelSettingsClient.load({ fresh: true });
      if (!revoked) setNotice('revocationUnconfirmed');
    } catch {
      setNotice('signOutFailed');
      setBusy(false);
    }
  };

  return { auth, busy, pending, notice, consentAccount, signIn, cancel, signOut, reload };
}
