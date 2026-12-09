import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { PlatformMode } from '../types/multiplayer';
import { isDesktopApp, resolveInitialServerUrl, saveServerUrl, toggleAppFullscreen } from '../utils/platform';

interface PlatformContextValue {
  mode: PlatformMode;
  isDesktop: boolean;
  osName: string;
  appVersion: string;
  serverUrl: string;
  setServerUrl: (url: string) => void;
  resetServerUrl: () => void;
  isFullscreen: boolean;
  toggleFullscreen: () => Promise<void>;
}

const PlatformContext = createContext<PlatformContextValue | null>(null);

export function PlatformProvider({ children }: { children: ReactNode }) {
  const desktop = isDesktopApp();
  const [osName, setOsName] = useState<string>(() => (desktop ? window.electronAPI?.platform || 'desktop' : 'web'));
  const [appVersion, setAppVersion] = useState<string>('0.1.0');
  const [electronDefaultUrl, setElectronDefaultUrl] = useState<string>('http://127.0.0.1:2567');
  const [serverUrl, setServerUrlState] = useState<string>(() => resolveInitialServerUrl());
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  useEffect(() => {
    if (!desktop || !window.electronAPI) {
      const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
      document.addEventListener('fullscreenchange', onFsChange);
      return () => document.removeEventListener('fullscreenchange', onFsChange);
    }

    let active = true;
    void window.electronAPI.getAppInfo().then((info) => {
      if (!active) return;
      setOsName(info.platform);
      setAppVersion(info.appVersion);
      setElectronDefaultUrl(info.defaultServerUrl);
      setServerUrlState((prev) => prev || resolveInitialServerUrl(info.defaultServerUrl));
    });
    void window.electronAPI.isFullscreen().then((fs) => {
      if (active) setIsFullscreen(fs);
    });
    const unsubscribe = window.electronAPI.onFullscreenChange((fs) => setIsFullscreen(fs));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [desktop]);

  const setServerUrl = useCallback((url: string) => {
    const clean = url.trim().replace(/\/+$/, '');
    saveServerUrl(clean);
    setServerUrlState(clean || resolveInitialServerUrl(electronDefaultUrl));
  }, [electronDefaultUrl]);

  const resetServerUrl = useCallback(() => {
    saveServerUrl('');
    setServerUrlState(resolveInitialServerUrl(electronDefaultUrl));
  }, [electronDefaultUrl]);

  const toggleFullscreen = useCallback(async () => {
    try {
      const next = await toggleAppFullscreen();
      setIsFullscreen(next);
    } catch {
      /* browser may deny fullscreen outside user gesture */
    }
  }, []);

  return (
    <PlatformContext.Provider
      value={{
        mode: desktop ? 'desktop' : 'web',
        isDesktop: desktop,
        osName,
        appVersion,
        serverUrl,
        setServerUrl,
        resetServerUrl,
        isFullscreen,
        toggleFullscreen,
      }}
    >
      {children}
    </PlatformContext.Provider>
  );
}

export function usePlatform(): PlatformContextValue {
  const ctx = useContext(PlatformContext);
  if (!ctx) throw new Error('usePlatform must be used within PlatformProvider');
  return ctx;
}
