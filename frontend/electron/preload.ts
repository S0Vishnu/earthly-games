import { contextBridge, ipcRenderer } from 'electron';

export interface ElectronAppInfo {
  isDesktop: boolean;
  platform: NodeJS.Platform;
  appVersion: string;
  defaultServerUrl: string;
}

const electronAPI = {
  isDesktop: true,
  platform: process.platform,
  getAppInfo: (): Promise<ElectronAppInfo> => ipcRenderer.invoke('app:get-info'),
  toggleFullscreen: (): Promise<boolean> => ipcRenderer.invoke('window:toggle-fullscreen'),
  isFullscreen: (): Promise<boolean> => ipcRenderer.invoke('window:is-fullscreen'),
  onFullscreenChange: (cb: (isFullscreen: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: boolean) => cb(value);
    ipcRenderer.on('window:fullscreen-changed', listener);
    return () => ipcRenderer.removeListener('window:fullscreen-changed', listener);
  },
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
