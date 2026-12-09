import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import type {
  GamePhase,
  GamePlayer,
  GameStartPayload,
  PlayerMovedPayload,
  PlayerTransform,
} from '../types/multiplayer';
import { useLobby } from './LobbyContext';
import { useSocket } from './SocketContext';

interface GameContextValue {
  phase: GamePhase;
  players: GamePlayer[];
  playersRef: MutableRefObject<Map<string, GamePlayer>>;
  localPlayerId: string | null;
  sendLocalTransform: (transform: PlayerTransform, force?: boolean) => void;
}

const GameContext = createContext<GameContextValue | null>(null);

export function GameProvider({ children }: { children: ReactNode }) {
  const { socket, socketId, status } = useSocket();
  const { currentLobby } = useLobby();
  const [phase, setPhase] = useState<GamePhase>('lobby');
  const [players, setPlayers] = useState<GamePlayer[]>([]);
  const playersRef = useRef<Map<string, GamePlayer>>(new Map());
  const lastEmitAtRef = useRef<number>(0);

  // Reset to lobby if we leave lobby or disconnect
  useEffect(() => {
    if (!currentLobby || status === 'disconnected') {
      playersRef.current.clear();
      setPlayers([]);
      setPhase('lobby');
    } else if (currentLobby.phase === 'lobby' && phase !== 'lobby') {
      playersRef.current.clear();
      setPlayers([]);
      setPhase('lobby');
    }
  }, [currentLobby, status, phase]);

  // Keep lobby player metadata (name/color) mirrored when in-game
  useEffect(() => {
    if (!currentLobby) return;
    for (const lp of currentLobby.players) {
      const existing = playersRef.current.get(lp.id);
      if (existing) {
        existing.name = lp.name;
        existing.color = lp.color;
        existing.isHost = lp.isHost;
      }
    }
  }, [currentLobby]);

  useEffect(() => {
    if (!socket) return;

    const onGameStarted = (payload: GameStartPayload) => {
      const nextMap = new Map<string, GamePlayer>();
      for (const p of payload.players) {
        nextMap.set(p.id, p);
      }
      playersRef.current = nextMap;
      setPlayers(payload.players);
      setPhase('playing');
    };

    const onGameEnded = () => {
      playersRef.current.clear();
      setPlayers([]);
      setPhase('lobby');
    };

    const onPlayerJoined = (player: GamePlayer) => {
      playersRef.current.set(player.id, player);
      setPlayers(Array.from(playersRef.current.values()));
    };

    const onPlayerLeft = ({ playerId }: { playerId: string }) => {
      if (playersRef.current.delete(playerId)) {
        setPlayers(Array.from(playersRef.current.values()));
      }
    };

    const onPlayerMoved = ({ playerId, transform }: PlayerMovedPayload) => {
      const target = playersRef.current.get(playerId);
      if (target) {
        target.transform = transform;
      }
    };

    socket.on('game:started', onGameStarted);
    socket.on('game:ended', onGameEnded);
    socket.on('game:player-joined', onPlayerJoined);
    socket.on('game:player-left', onPlayerLeft);
    socket.on('player:moved', onPlayerMoved);

    return () => {
      socket.off('game:started', onGameStarted);
      socket.off('game:ended', onGameEnded);
      socket.off('game:player-joined', onPlayerJoined);
      socket.off('game:player-left', onPlayerLeft);
      socket.off('player:moved', onPlayerMoved);
    };
  }, [socket]);

  const sendLocalTransform = useCallback(
    (transform: PlayerTransform, force = false) => {
      if (!socket?.connected || phase !== 'playing') return;
      if (socketId) {
        const local = playersRef.current.get(socketId);
        if (local) local.transform = transform;
      }
      const now = performance.now();
      if (!force && now - lastEmitAtRef.current < 40) return;
      lastEmitAtRef.current = now;
      socket.emit('player:move', transform);
    },
    [socket, socketId, phase],
  );

  return (
    <GameContext.Provider
      value={{
        phase,
        players,
        playersRef,
        localPlayerId: socketId,
        sendLocalTransform,
      }}
    >
      {children}
    </GameContext.Provider>
  );
}

export function useGame(): GameContextValue {
  const ctx = useContext(GameContext);
  if (!ctx) throw new Error('useGame must be used within GameProvider');
  return ctx;
}
