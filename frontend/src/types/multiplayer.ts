export type GamePhase = 'lobby' | 'playing';
export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';
export type PlatformMode = 'web' | 'desktop';

export interface PlayerTransform {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  vy: number;
  onGround: boolean;
  isSprinting: boolean;
}

export interface LobbyPlayer {
  id: string;
  name: string;
  color: string;
  ready: boolean;
  isHost: boolean;
}

export interface GamePlayer extends LobbyPlayer {
  transform: PlayerTransform;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  senderColor: string;
  text: string;
  timestamp: number;
}

export interface LobbyState {
  code: string;
  name: string;
  isPublic: boolean;
  maxPlayers: number;
  hostId: string;
  phase: GamePhase;
  players: LobbyPlayer[];
  chat: ChatMessage[];
  createdAt: number;
}

export interface PublicLobbySummary {
  code: string;
  name: string;
  playerCount: number;
  maxPlayers: number;
  phase: GamePhase;
  hostName: string;
}

export interface GameStartPayload {
  code: string;
  players: GamePlayer[];
}

export interface PlayerMovedPayload {
  playerId: string;
  transform: PlayerTransform;
}

export interface ElectronAPI {
  isDesktop: boolean;
  platform: string;
  getAppInfo: () => Promise<{
    isDesktop: boolean;
    platform: string;
    appVersion: string;
    defaultServerUrl: string;
  }>;
  toggleFullscreen: () => Promise<boolean>;
  isFullscreen: () => Promise<boolean>;
  onFullscreenChange: (cb: (isFullscreen: boolean) => void) => () => void;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}
