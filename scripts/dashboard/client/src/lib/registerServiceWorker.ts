/**
 * Registers /sw.js, the voice-asset cache (public/sw.js). Production and secure contexts
 * only: the plain-http LAN origin cannot use a service worker. Never throws into boot.
 */
export interface VoiceWorkerEnv {
  prod: boolean;
  hasServiceWorker: boolean;
  isSecureContext: boolean;
  register: (scriptUrl: string) => Promise<unknown>;
}

function defaultEnv(): VoiceWorkerEnv {
  return {
    prod: import.meta.env.PROD,
    hasServiceWorker: 'serviceWorker' in navigator,
    isSecureContext: window.isSecureContext,
    register: (url) => navigator.serviceWorker.register(url),
  };
}

export async function registerVoiceAssetWorker(env: VoiceWorkerEnv = defaultEnv()): Promise<boolean> {
  if (!env.prod || !env.hasServiceWorker) return false;
  if (!env.isSecureContext) {
    console.info('[sw] voice asset cache disabled: service workers need HTTPS or localhost (insecure origin)');
    return false;
  }
  try {
    await env.register('/sw.js');
    return true;
  } catch (err) {
    console.warn('[sw] voice asset worker registration failed', err);
    return false;
  }
}
