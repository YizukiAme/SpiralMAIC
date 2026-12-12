'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { CHATGPT_PLAN_LIMIT } from '@/lib/ai/chatgpt-plan';
import { useChatGPTPlanSession } from '@/lib/client/chatgpt-plan';
import { useI18n } from '@/lib/hooks/use-i18n';
import { modelSettingsClient } from '@/lib/model-settings/client';
import { assignService } from '@/lib/model-settings/services';
import { slotEditable } from '@/lib/model-settings/shape';
import { ChatGPTPlanUsage } from './chatgpt-plan-usage';
import { applyErrorText, rootUse, type ServicePanelProps, type T } from './server-settings';

const PLAN = 'settings.chatgptPlan';
const VERIFICATION_KEYS: Record<number, string> = {
  401: `${PLAN}.expired`,
  403: `${PLAN}.forbidden`,
  503: `${PLAN}.serviceUnavailable`,
};
const SELECT_CLASS = 'h-9 max-w-full rounded-md border bg-background px-2 text-sm';

function FirstSignIn({ accountId, t }: { accountId: string; t: T }) {
  // Only the dismissal mark is stored in the browser. Registrations with the
  // same email have distinct opaque account IDs and get their own confirmation.
  const key = `openmaic:chatgpt-plan:welcome:${accountId}`;
  const [open, setOpen] = useState(() => {
    try {
      return !localStorage.getItem(key);
    } catch {
      return true;
    }
  });
  const dismiss = () => {
    setOpen(false);
    try {
      localStorage.setItem(key, '1');
    } catch {
      // The confirmation can still be dismissed when browser storage is unavailable.
    }
  };
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && dismiss()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(`${PLAN}.welcome`)}</AlertDialogTitle>
          <AlertDialogDescription>{t(`${PLAN}.welcomeDetail`)}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction>{t(`${PLAN}.gotIt`)}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function PlanModels({
  view,
  apply,
  entry,
  t,
  verificationPending,
  reload,
}: ServicePanelProps & {
  t: T;
  verificationPending?: boolean;
  reload: () => void;
}) {
  const catalog = entry.provider?.capabilities.chat ?? entry.preset?.capabilities.chat;
  const models = catalog?.models ?? [];
  const emptyReason =
    catalog?.catalogError ?? (verificationPending ? 'serviceUnavailable' : 'noModels');
  const current = rootUse(view, 'chat', entry.id);
  const [choice, setChoice] = useState(current.modelId ?? '');
  const model = models.find((item) => item.id === choice) ?? models[0];
  const [busy, setBusy] = useState<'use' | 'test' | null>(null);
  const [message, setMessage] = useState('');
  const [verification, setVerification] = useState<string>();
  const inUse = current.inUse && current.modelId === model?.id;

  const selectModel = async () => {
    if (!model || !slotEditable(current.slot)) return;
    setBusy('use');
    setMessage('');
    try {
      const result = await assignService(apply, view, entry, 'llm', model.id);
      if (!result.ok) setMessage(applyErrorText(result, t));
    } finally {
      setBusy(null);
    }
  };
  const verify = async () => {
    if (!model) return;
    setBusy('test');
    setMessage('');
    setVerification(undefined);
    try {
      const response = await fetch('/api/verify-model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          entry.provider
            ? { provider: entry.id, model: model.id }
            : { account: 'chatgpt-plan', modelId: model.id },
        ),
      });
      if (response.status === 429) {
        const body = await response.json().catch(() => null);
        setVerification(
          body?.reason === CHATGPT_PLAN_LIMIT ? `${PLAN}.limit` : `${PLAN}.rateLimited`,
        );
      } else {
        setVerification(
          response.ok
            ? 'settings.connectionSuccess'
            : (VERIFICATION_KEYS[response.status] ?? 'settings.connectionFailed'),
        );
      }
    } catch {
      setVerification(VERIFICATION_KEYS[503]);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-3 border-t pt-4">
      {model && !verificationPending ? (
        <>
          <label className="flex flex-col items-start gap-1.5 text-sm font-medium">
            {t('settings.availableModels')}
            <select
              value={model.id}
              disabled={!!busy}
              className={SELECT_CLASS}
              onChange={(event) => {
                setChoice(event.target.value);
                setMessage('');
                setVerification(undefined);
              }}
            >
              {models.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            {slotEditable(current.slot) && !inUse && (
              <Button size="sm" onClick={() => void selectModel()} disabled={!!busy}>
                {t(`${PLAN}.useDefault`)}
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => void verify()} disabled={!!busy}>
              {t(busy === 'test' ? 'settings.testingConnection' : 'settings.testConnection')}
            </Button>
          </div>
        </>
      ) : (
        <div className="space-y-2">
          <p role="status" className="text-sm text-muted-foreground">
            {t(`${PLAN}.${emptyReason}`)}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={!!busy}
            onClick={async () => {
              setBusy('test');
              try {
                await modelSettingsClient.load({ fresh: true });
                if (
                  verificationPending ||
                  emptyReason === 'permission' ||
                  emptyReason === 'expired'
                )
                  reload();
              } finally {
                setBusy(null);
              }
            }}
          >
            {t('common.retry')}
          </Button>
        </div>
      )}
      {message && (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      )}
      {model && !verificationPending && verification && (
        <p role="status" className="text-sm">
          {t(verification)}
        </p>
      )}
      <ChatGPTPlanUsage
        t={t}
        inUse={current.inUse}
        primary={
          model && !verificationPending ? verification === `${PLAN}.limit` : emptyReason === 'limit'
        }
      />
    </div>
  );
}

export function ChatGPTPlanSettings(props: ServicePanelProps) {
  const { t } = useI18n();
  const { auth, busy, pending, notice, consentAccount, signIn, cancel, signOut, reload } =
    useChatGPTPlanSession(props.apply);
  const [choice, setChoice] = useState<{ initial?: string; id: string }>();
  const accounts = auth?.accounts ?? [];
  const account = accounts.find((item) => item.id === auth?.activeAccountId);
  // Consent can still be needed for a second registration while the old account is active.
  const initial = consentAccount ?? account?.id ?? accounts[0]?.id;
  const selected = (choice?.initial === initial ? choice?.id : undefined) ?? initial;
  const hasGrant = auth?.connected && auth.planPermission !== 'required';

  if (!auth) {
    return notice ? (
      <div className="space-y-2">
        <p role="alert" className="text-sm">
          {t(`${PLAN}.${notice}`)}
        </p>
        <Button size="sm" variant="outline" onClick={reload}>
          {t('common.retry')}
        </Button>
      </div>
    ) : (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        {t('common.loading')}
      </p>
    );
  }
  if (!auth.available) {
    return (
      <p role="status" className="rounded-md bg-muted p-3 text-sm">
        {t(auth.reason ? `${PLAN}.unavailable.${auth.reason}` : `${PLAN}.serviceUnavailable`)}
      </p>
    );
  }

  return (
    <div className="max-w-2xl space-y-4">
      <p className="text-sm leading-relaxed text-muted-foreground">
        {t(`${PLAN}.description`)}{' '}
        <a
          href="https://openai.com/policies/terms-of-use/"
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline underline-offset-2"
        >
          {t(`${PLAN}.terms`)}
        </a>
      </p>
      <div className="space-y-3">
        <p className="text-sm font-medium">
          {hasGrant
            ? t(`${PLAN}.activeAccount`, { account: account?.label ?? auth.email ?? 'ChatGPT' })
            : t(
                auth.planPermission === 'required'
                  ? `${PLAN}.permission`
                  : auth.activeAccountId
                    ? `${PLAN}.expired`
                    : `${PLAN}.signedOut`,
              )}
        </p>
        {accounts.length > 0 && (
          <label className="flex flex-col items-start gap-1.5 text-sm">
            {t(`${PLAN}.chooseAccount`)}
            <select
              disabled={busy || pending}
              className={SELECT_CLASS}
              value={selected}
              onChange={(event) => setChoice({ initial, id: event.target.value })}
            >
              {accounts.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
              <option value="new">{t(`${PLAN}.newAccount`)}</option>
            </select>
          </label>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {pending ? (
            <>
              <span role="status" className="text-sm">
                {t('settings.codexOAuth.waiting')}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setChoice(undefined);
                  void cancel();
                }}
                disabled={busy}
              >
                {t('settings.codexOAuth.cancel')}
              </Button>
            </>
          ) : (
            <>
              <Button
                size="sm"
                data-oai-siwc-button=""
                className="gap-2 bg-black text-white hover:bg-black/85 dark:bg-white dark:text-black dark:hover:bg-white/85"
                disabled={busy}
                onClick={() => void signIn(selected)}
              >
                <img src="/logos/openai.svg" alt="" className="size-4 invert dark:invert-0" />
                {t(`${PLAN}.continue`)}
              </Button>
              {(auth.connected || auth.activeAccountId) && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void signOut()}>
                  {t('settings.codexOAuth.signOut')}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
      {notice && !(notice === 'permission' && auth.planPermission === 'required') && (
        <div role="status" className="space-y-2 text-sm">
          <p>{t(`${PLAN}.${notice}`)}</p>
          {notice === 'revocationUnconfirmed' && <ChatGPTPlanUsage t={t} primary />}
          {(notice === 'statusFailed' || notice === 'saveFailed') && (
            <Button size="sm" variant="outline" onClick={reload}>
              {t('common.retry')}
            </Button>
          )}
        </div>
      )}
      {hasGrant && !busy && !pending && notice !== 'statusFailed' && (
        <>
          <PlanModels
            key={auth.activeAccountId}
            {...props}
            t={t}
            reload={reload}
            verificationPending={auth.verificationPending}
          />
          {!auth.verificationPending && (
            <FirstSignIn
              key={`welcome:${auth.activeAccountId ?? 'local'}`}
              accountId={auth.activeAccountId ?? 'local'}
              t={t}
            />
          )}
        </>
      )}
    </div>
  );
}
