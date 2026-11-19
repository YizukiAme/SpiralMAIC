import { ExternalLink } from 'lucide-react';
import { cn } from '@/lib/utils';
import { CHATGPT_PLAN_USAGE_URL } from '@/lib/ai/chatgpt-plan';

/** Shown beside a model currently using the user's plan, and for quota recovery. */
export function ChatGPTPlanUsage({
  t,
  inUse,
  primary,
}: {
  t: (key: string) => string;
  inUse?: boolean;
  primary?: boolean;
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      {inUse && <span className="font-medium">{t('settings.chatgptPlan.inUse')}</span>}
      <a
        href={CHATGPT_PLAN_USAGE_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={cn(
          'inline-flex items-center gap-1 rounded-sm text-primary underline-offset-4 hover:underline',
          primary && 'rounded-md bg-primary px-3 py-2 font-medium text-primary-foreground',
        )}
      >
        {t('settings.chatgptPlan.manageUsage')}
        <ExternalLink className="size-3" aria-hidden="true" />
      </a>
    </span>
  );
}
