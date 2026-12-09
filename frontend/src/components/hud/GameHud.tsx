import { useEffect, useState } from 'react';
import { useGame } from '../../contexts/GameContext';
import { useLobby } from '../../contexts/LobbyContext';
import { usePlatform } from '../../contexts/PlatformContext';
import { useSocket } from '../../contexts/SocketContext';

interface GameHudProps {
  pointerLocked: boolean;
}

export function GameHud({ pointerLocked }: GameHudProps) {
  const { mode, isFullscreen, toggleFullscreen } = usePlatform();
  const { latencyMs } = useSocket();
  const { currentLobby, isHost, leaveLobby, returnToLobby } = useLobby();
  const { players, localPlayerId } = useGame();
  const [showPlayers, setShowPlayers] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        setShowPlayers((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <>
      <div className="game-hud-top glass interactive">
        <span style={{ fontFamily: 'var(--mono)', fontSize: 12, color: 'var(--accent)', fontWeight: 600 }}>
          {currentLobby?.code ?? 'WORLD'}
        </span>
        <span style={{ fontSize: 12, color: 'var(--text-2)' }}>
          {players.length} {players.length === 1 ? 'player' : 'players'}
        </span>
        {latencyMs !== null && (
          <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--text-3)' }}>{latencyMs}ms</span>
        )}
        <span className="badge">{mode === 'desktop' ? 'Desktop' : 'Web'}</span>

        <button type="button" className="eg-btn sm" onClick={() => setShowPlayers((v) => !v)}>
          Players
        </button>

        <button type="button" className="eg-btn sm" onClick={() => void toggleFullscreen()}>
          {isFullscreen ? 'Window' : 'Fullscreen'}
        </button>

        {isHost && (
          <button type="button" className="eg-btn sm" onClick={returnToLobby}>
            Lobby
          </button>
        )}

        <button type="button" className="eg-btn sm danger" onClick={leaveLobby}>
          Leave
        </button>
      </div>

      {showPlayers && (
        <div className="game-hud-players glass interactive">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)' }}>Players in Scene</span>
            <button type="button" className="eg-btn sm" onClick={() => setShowPlayers(false)}>
              Close
            </button>
          </div>
          {players.map((p) => (
            <div key={p.id} className="player-row">
              <div className="player-id">
                <span className="player-cube-dot" style={{ backgroundColor: p.color }} />
                <span style={{ fontSize: 13 }}>
                  {p.name}
                  {p.id === localPlayerId ? ' (You)' : ''}
                </span>
              </div>
              {p.isHost && <span className="badge host">Host</span>}
            </div>
          ))}
        </div>
      )}

      {!pointerLocked && (
        <div className="lock-banner glass">
          Click the ground/sky to lock mouse camera · or drag with mouse · use Arrows to look
        </div>
      )}

      <div className="controls-bar glass">
        <span>
          <span className="kbd">W</span>
          <span className="kbd">A</span>
          <span className="kbd">S</span>
          <span className="kbd">D</span> Move
        </span>
        <span>
          <span className="kbd">Shift</span> Fast
        </span>
        <span>
          <span className="kbd">Space</span> Jump
        </span>
        <span>
          <span className="kbd">Arrows</span> / Mouse Camera
        </span>
        <span>
          <span className="kbd">Scroll</span> Zoom
        </span>
        <span>
          <span className="kbd">Tab</span> Players
        </span>
      </div>
    </>
  );
}
