import { validateOwnerIdentityConfiguration } from '@/lib/server/identity/registry';
import { declaredPublishAddress, isLoopbackAddress } from '@/lib/server/publish-address';
import { isServerlessEnvironment } from '@/lib/server/serverless-environment';

/** Apply the same operator boundary to settings, queued work and direct model requests. */
export function chatGPTPlanUnavailableReason():
  | 'disabled'
  | 'single-user'
  | 'hosted'
  | 'loopback'
  | null {
  if (process.env.OPENMAIC_CHATGPT_PLAN_ENABLED !== 'true') return 'disabled';
  if (isServerlessEnvironment(process.env)) return 'hosted';
  if (!isLoopbackAddress(declaredPublishAddress() ?? '')) return 'loopback';
  const origin = process.env.OPENMAIC_APP_ORIGIN?.trim();
  if (origin && !isLoopbackAddress(URL.parse(origin)?.hostname ?? '')) return 'loopback';
  try {
    return validateOwnerIdentityConfiguration() === 'singleUser' ? null : 'single-user';
  } catch {
    return 'single-user';
  }
}

/** The browser's published port can differ from the Node port (Compose, SSH). */
export function localPlanOrigin(request: Request): URL | null {
  const url = new URL(request.url);
  const host = request.headers.get('host') ?? url.host;
  const forwarded = request.headers.get('x-forwarded-host');
  const parseHost = (value: string) => {
    const parsed = URL.parse(`http://${value}`);
    return parsed &&
      parsed.host === value.toLowerCase().replace(/:80$/, '') &&
      isLoopbackAddress(parsed.hostname)
      ? parsed
      : null;
  };
  // Next constructs request.url from the listener address inside the container.
  // Compose can listen on 0.0.0.0 internally while publishing only to 127.0.0.1.
  if (!isLoopbackAddress(url.hostname) && url.hostname !== '0.0.0.0' && url.hostname !== '[::]')
    return null;
  if (forwarded && !parseHost(forwarded)) return null;
  return parseHost(host);
}
