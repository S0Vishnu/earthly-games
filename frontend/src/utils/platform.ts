const SERVER_URL_KEY = 'earthly.serverUrl';

export function isDesktopApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.electronAPI?.isDesktop);
}

export function getEnvServerUrl(): string {
  return (import.meta.env.VITE_SERVER_URL as string | undefined)?.trim() || '';
}

export function getSavedServerUrl(): string {
  try {
    return localStorage.getItem(SERVER_URL_KEY)?.trim() || '';
  } catch {
    return '';
  }
}

export function saveServerUrl(url: string): void {
  try {
    const clean = url.trim().replace(/\/+$/, '');
    if (clean) localStorage.setItem(SERVER_URL_KEY, clean);
    else localStorage.removeItem(SERVER_URL_KEY);
  } catch {
    /* ignore storage errors */
  }
}

export function resolveInitialServerUrl(electronDefault?: string): string {
  const saved = getSavedServerUrl();
  if (saved) return saved;

  const envUrl = getEnvServerUrl();
  if (envUrl) return envUrl;

  if (isDesktopApp() || (typeof window !== 'undefined' && window.location.protocol === 'file:')) {
    return electronDefault || 'http://127.0.0.1:2567';
  }

  // Empty string connects via same-origin (Vite dev proxy / reverse proxy)
  return '';
}

export async function toggleAppFullscreen(): Promise<boolean> {
  if (window.electronAPI) {
    return window.electronAPI.toggleFullscreen();
  }
  if (!document.fullscreenElement) {
    await document.documentElement.requestFullscreen?.();
    return true;
  }
  await document.exitFullscreen?.();
  return false;
}
