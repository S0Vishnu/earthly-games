import { useEffect, useRef, useState } from 'react';
import { GameHud } from './components/hud/GameHud';
import { LobbyPage } from './components/lobby/LobbyPage';
import { useGame } from './contexts/GameContext';
import { WorldEngine } from './core/WorldEngine';

let sharedEngine: WorldEngine | null = null;

export function App() {
  const { phase, playersRef, localPlayerId, sendLocalTransform } = useGame();
  const [pointerLocked, setPointerLocked] = useState(false);

  const localPlayerIdRef = useRef<string | null>(localPlayerId);
  const sendTransformRef = useRef(sendLocalTransform);

  localPlayerIdRef.current = localPlayerId;
  sendTransformRef.current = sendLocalTransform;

  useEffect(() => {
    const worldEl = document.getElementById('world');
    const worldUiEl = document.getElementById('ui');
    if (!worldEl || !worldUiEl) return;

    const callbacks = {
      getPlayersMap: () => playersRef.current,
      getLocalPlayerId: () => localPlayerIdRef.current,
      onLocalTransform: (transform: Parameters<typeof sendLocalTransform>[0], force?: boolean) =>
        sendTransformRef.current(transform, force),
      onPointerLockChange: (locked: boolean) => setPointerLocked(locked),
    };

    if (!sharedEngine) {
      sharedEngine = new WorldEngine(worldEl, worldUiEl, callbacks);
    } else {
      sharedEngine.setCallbacks(callbacks);
    }
  }, [playersRef]);

  useEffect(() => {
    if (!sharedEngine) return;

    if (phase === 'playing') {
      const spawn = localPlayerId ? playersRef.current.get(localPlayerId)?.transform : undefined;
      sharedEngine.setMode('playing', spawn);
    } else {
      setPointerLocked(false);
      sharedEngine.setMode('lobby');
    }
  }, [phase, localPlayerId, playersRef]);

  return phase === 'lobby' ? <LobbyPage /> : <GameHud pointerLocked={pointerLocked} />;
}
