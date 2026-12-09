import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import gameConfig from '../../../config/game.json';
import type { ChatMessage, LobbyPlayer, LobbyState, PublicLobbySummary } from '../types/multiplayer';
import { useSocket } from './SocketContext';

const PLAYER_NAME_KEY = 'earthly.playerName';
const PLAYER_COLOR_KEY = 'earthly.playerColor';

export const PLAYER_COLORS: string[] = gameConfig.playerColors;

function loadSavedName(): string {
  try {
    const saved = localStorage.getItem(PLAYER_NAME_KEY);
    if (saved?.trim()) return saved.trim();
  } catch {
    /* ignore */
  }
  return `Explorer-${Math.floor(100 + Math.random() * 900)}`;
}

function loadSavedColor(): string {
  try {
    const saved = localStorage.getItem(PLAYER_COLOR_KEY);
    if (saved && PLAYER_COLORS.includes(saved)) return saved;
  } catch {
    /* ignore */
  }
  return PLAYER_COLORS[Math.floor(Math.random() * PLAYER_COLORS.length)];
}

interface LobbyContextValue {
  playerName: string;
  playerColor: string;
  setPlayerName: (name: string) => void;
  setPlayerColor: (color: string) => void;
  publicLobbies: PublicLobbySummary[];
  currentLobby: LobbyState | null;
  localPlayer: LobbyPlayer | null;
  isHost: boolean;
  lobbyError: string | null;
  clearLobbyError: () => void;
  refreshLobbies: () => void;
  createLobby: (opts?: { lobbyName?: string; isPublic?: boolean; maxPlayers?: number }) => Promise<boolean>;
  joinLobby: (code: string) => Promise<boolean>;
  leaveLobby: () => void;
  toggleReady: () => void;
  sendChat: (text: string) => void;
  startGame: () => Promise<boolean>;
  returnToLobby: () => void;
}

const LobbyContext = createContext<LobbyContextValue | null>(null);

export function LobbyProvider({ children }: { children: ReactNode }) {
  const { socket, socketId, status } = useSocket();
  const [playerName, setPlayerNameState] = useState<string>(loadSavedName);
  const [playerColor, setPlayerColorState] = useState<string>(loadSavedColor);
  const [publicLobbies, setPublicLobbies] = useState<PublicLobbySummary[]>([]);
  const [currentLobby, setCurrentLobby] = useState<LobbyState | null>(null);
  const [lobbyError, setLobbyError] = useState<string | null>(null);

  useEffect(() => {
    if (status === 'disconnected') {
      setCurrentLobby(null);
    }
  }, [status]);

  useEffect(() => {
    if (!socket) return;

    const onLobbiesList = (list: PublicLobbySummary[]) => {
      setPublicLobbies(list ?? []);
    };

    const onLobbyState = (lobby: LobbyState | null) => {
      setCurrentLobby(lobby);
    };

    const onLobbyChat = (msg: ChatMessage) => {
      setCurrentLobby((prev) => {
        if (!prev) return prev;
        if (prev.chat.some((m) => m.id === msg.id)) return prev;
        return { ...prev, chat: [...prev.chat.slice(-49), msg] };
      });
    };

    socket.on('lobbies:list', onLobbiesList);
    socket.on('lobby:state', onLobbyState);
    socket.on('lobby:chat', onLobbyChat);

    return () => {
      socket.off('lobbies:list', onLobbiesList);
      socket.off('lobby:state', onLobbyState);
      socket.off('lobby:chat', onLobbyChat);
    };
  }, [socket]);

  const setPlayerName = useCallback(
    (name: string) => {
      setPlayerNameState(name);
      try {
        localStorage.setItem(PLAYER_NAME_KEY, name);
      } catch {
        /* ignore */
      }
      if (socket?.connected && currentLobby) {
        socket.emit('lobby:update-player', { name });
      }
    },
    [socket, currentLobby],
  );

  const setPlayerColor = useCallback(
    (color: string) => {
      setPlayerColorState(color);
      try {
        localStorage.setItem(PLAYER_COLOR_KEY, color);
      } catch {
        /* ignore */
      }
      if (socket?.connected && currentLobby) {
        socket.emit('lobby:update-player', { color });
      }
    },
    [socket, currentLobby],
  );

  const refreshLobbies = useCallback(() => {
    socket?.emit('lobbies:refresh');
  }, [socket]);

  const createLobby = useCallback(
    (opts?: { lobbyName?: string; isPublic?: boolean; maxPlayers?: number }) =>
      new Promise<boolean>((resolve) => {
        if (!socket?.connected) {
          setLobbyError('Not connected to multiplayer server.');
          resolve(false);
          return;
        }
        setLobbyError(null);
        socket.emit(
          'lobby:create',
          {
            playerName,
            color: playerColor,
            lobbyName: opts?.lobbyName,
            isPublic: opts?.isPublic ?? true,
            maxPlayers: opts?.maxPlayers ?? gameConfig.maxPlayersPerLobby,
          },
          (res: { ok: boolean; lobby?: LobbyState; error?: string }) => {
            if (res?.ok && res.lobby) {
              setCurrentLobby(res.lobby);
              resolve(true);
            } else {
              setLobbyError(res?.error || 'Failed to create lobby.');
              resolve(false);
            }
          },
        );
      }),
    [socket, playerName, playerColor],
  );

  const joinLobby = useCallback(
    (code: string) =>
      new Promise<boolean>((resolve) => {
        if (!socket?.connected) {
          setLobbyError('Not connected to multiplayer server.');
          resolve(false);
          return;
        }
        const cleanCode = code.trim().toUpperCase();
        if (!cleanCode) {
          setLobbyError('Enter a lobby code.');
          resolve(false);
          return;
        }
        setLobbyError(null);
        socket.emit(
          'lobby:join',
          { code: cleanCode, playerName, color: playerColor },
          (res: { ok: boolean; lobby?: LobbyState; error?: string }) => {
            if (res?.ok && res.lobby) {
              setCurrentLobby(res.lobby);
              resolve(true);
            } else {
              setLobbyError(res?.error || 'Could not join lobby.');
              resolve(false);
            }
          },
        );
      }),
    [socket, playerName, playerColor],
  );

  const leaveLobby = useCallback(() => {
    socket?.emit('lobby:leave');
    setCurrentLobby(null);
  }, [socket]);

  const localPlayer = useMemo(
    () => currentLobby?.players.find((p) => p.id === socketId) ?? null,
    [currentLobby, socketId],
  );

  const isHost = Boolean(currentLobby && socketId && currentLobby.hostId === socketId);

  const toggleReady = useCallback(() => {
    if (!socket?.connected || !localPlayer) return;
    socket.emit('lobby:update-player', { ready: !localPlayer.ready });
  }, [socket, localPlayer]);

  const sendChat = useCallback(
    (text: string) => {
      if (!socket?.connected || !text.trim()) return;
      socket.emit('lobby:chat', { text });
    },
    [socket],
  );

  const startGame = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        if (!socket?.connected) {
          resolve(false);
          return;
        }
        socket.emit('lobby:start', (res: { ok: boolean; error?: string }) => {
          if (!res?.ok) setLobbyError(res?.error || 'Failed to start game.');
          resolve(Boolean(res?.ok));
        });
      }),
    [socket],
  );

  const returnToLobby = useCallback(() => {
    socket?.emit('game:return-to-lobby');
  }, [socket]);

  const clearLobbyError = useCallback(() => setLobbyError(null), []);

  return (
    <LobbyContext.Provider
      value={{
        playerName,
        playerColor,
        setPlayerName,
        setPlayerColor,
        publicLobbies,
        currentLobby,
        localPlayer,
        isHost,
        lobbyError,
        clearLobbyError,
        refreshLobbies,
        createLobby,
        joinLobby,
        leaveLobby,
        toggleReady,
        sendChat,
        startGame,
        returnToLobby,
      }}
    >
      {children}
    </LobbyContext.Provider>
  );
}

export function useLobby(): LobbyContextValue {
  const ctx = useContext(LobbyContext);
  if (!ctx) throw new Error('useLobby must be used within LobbyProvider');
  return ctx;
}
