import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PLAYER_COLORS, useLobby } from '../../contexts/LobbyContext';
import { usePlatform } from '../../contexts/PlatformContext';
import { useSocket } from '../../contexts/SocketContext';

export function LobbyPage() {
  const { mode, osName, serverUrl, setServerUrl, resetServerUrl, isFullscreen, toggleFullscreen } = usePlatform();
  const { status, error: socketError, latencyMs, reconnect } = useSocket();
  const {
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
  } = useLobby();

  const [lobbyNameInput, setLobbyNameInput] = useState('');
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [chatInput, setChatInput] = useState('');
  const [showServerConfig, setShowServerConfig] = useState(false);
  const [serverDraft, setServerDraft] = useState(serverUrl);
  const [copiedCode, setCopiedCode] = useState(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setServerDraft(serverUrl);
  }, [serverUrl]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [currentLobby?.chat.length]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    await createLobby({
      lobbyName: lobbyNameInput.trim() || undefined,
      isPublic,
    });
  };

  const handleJoin = async (e: FormEvent) => {
    e.preventDefault();
    await joinLobby(joinCodeInput);
  };

  const handleChat = (e: FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim()) return;
    sendChat(chatInput);
    setChatInput('');
  };

  const handleSaveServer = (e: FormEvent) => {
    e.preventDefault();
    setServerUrl(serverDraft);
    setShowServerConfig(false);
  };

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1500);
    } catch {
      /* ignore clipboard denial */
    }
  };

  const activeError = lobbyError || (status === 'error' ? socketError : null);

  return (
    <div className="lobby-backdrop interactive">
      <section className="lobby-shell glass" aria-label="Multiplayer Lobby">
        <header className="lobby-header">
          <div className="lobby-brand">
            <div className="lobby-logo" aria-hidden="true">
              <div className="lobby-cube-icon" />
            </div>
            <div>
              <h1 className="lobby-title">Earthly Games</h1>
              <div className="lobby-sub">Multiplayer 3D World · Web &amp; Desktop</div>
            </div>
          </div>

          <div className="lobby-status-row">
            <span className="pill" title="Runtime environment">
              {mode === 'desktop' ? `Desktop (${osName})` : 'Web App'}
            </span>

            <span className="pill">
              <span className={`dot ${status}`} />
              {status === 'connected'
                ? `Connected${latencyMs !== null ? ` · ${latencyMs}ms` : ''}`
                : status === 'connecting'
                  ? 'Connecting...'
                  : 'Offline'}
            </span>

            <button
              type="button"
              className="pill pill-btn"
              onClick={() => setShowServerConfig((v) => !v)}
            >
              Server
            </button>

            <button type="button" className="pill pill-btn" onClick={() => void toggleFullscreen()}>
              {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            </button>
          </div>
        </header>

        {showServerConfig && (
          <form className="server-bar" onSubmit={handleSaveServer}>
            <label htmlFor="server-url-input">Server URL:</label>
            <input
              id="server-url-input"
              className="eg-input"
              style={{ flex: 1, minWidth: 220 }}
              value={serverDraft}
              onChange={(e) => setServerDraft(e.target.value)}
              placeholder={mode === 'desktop' ? 'http://127.0.0.1:2567' : 'Same origin proxy (or http://host:2567)'}
            />
            <button type="submit" className="eg-btn sm primary">
              Apply
            </button>
            <button
              type="button"
              className="eg-btn sm"
              onClick={() => {
                resetServerUrl();
                setShowServerConfig(false);
              }}
            >
              Reset
            </button>
            <button type="button" className="eg-btn sm" onClick={reconnect}>
              Reconnect
            </button>
          </form>
        )}

        {activeError && (
          <div className="error-banner" role="alert">
            <span>{activeError}</span>
            <button
              type="button"
              className="eg-btn sm"
              onClick={() => {
                clearLobbyError();
                if (status !== 'connected') reconnect();
              }}
            >
              {status !== 'connected' ? 'Retry' : 'Dismiss'}
            </button>
          </div>
        )}

        <div className="profile-card">
          <div className="cube-preview" style={{ backgroundColor: playerColor }} title="Your player cube" />

          <div className="profile-field">
            <label className="field-label" htmlFor="player-name">
              Player Name
            </label>
            <input
              id="player-name"
              className="eg-input"
              maxLength={20}
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
              placeholder="Enter nickname"
            />
          </div>

          <div className="profile-field" style={{ flex: 1 }}>
            <span className="field-label">Cube Color</span>
            <div className="color-swatches">
              {PLAYER_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  className={`swatch ${playerColor.toLowerCase() === color.toLowerCase() ? 'active' : ''}`}
                  style={{ backgroundColor: color }}
                  aria-label={`Choose color ${color}`}
                  onClick={() => setPlayerColor(color)}
                />
              ))}
            </div>
          </div>
        </div>

        {!currentLobby ? (
          <div className="lobby-grid">
            <div className="lobby-panel">
              <h2 className="panel-title">Create or Join</h2>

              <form onSubmit={handleCreate} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <input
                  className="eg-input"
                  maxLength={28}
                  value={lobbyNameInput}
                  onChange={(e) => setLobbyNameInput(e.target.value)}
                  placeholder={`${playerName || 'Player'}'s World`}
                />
                <div className="form-row" style={{ justifyContent: 'space-between' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-2)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={isPublic}
                      onChange={(e) => setIsPublic(e.target.checked)}
                    />
                    List in public lobbies
                  </label>
                  <button type="submit" className="eg-btn primary" disabled={status !== 'connected'}>
                    Create Lobby
                  </button>
                </div>
              </form>

              <div className="divider" />

              <form onSubmit={handleJoin} className="form-row">
                <input
                  className="eg-input"
                  maxLength={8}
                  value={joinCodeInput}
                  onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                  placeholder="Enter room code (e.g. AB12CD)"
                  style={{ fontFamily: 'var(--mono)', letterSpacing: '0.08em' }}
                />
                <button type="submit" className="eg-btn" disabled={status !== 'connected'}>
                  Join Code
                </button>
              </form>
            </div>

            <div className="lobby-panel">
              <h2 className="panel-title">
                <span>Public Lobbies ({publicLobbies.length})</span>
                <button
                  type="button"
                  className="eg-btn sm"
                  onClick={refreshLobbies}
                  disabled={status !== 'connected'}
                >
                  Refresh
                </button>
              </h2>

              <div className="lobby-list">
                {publicLobbies.length === 0 ? (
                  <div className="empty-state">
                    {status === 'connected'
                      ? 'No public lobbies yet. Create one to start exploring!'
                      : 'Waiting for server connection...'}
                  </div>
                ) : (
                  publicLobbies.map((item) => (
                    <div key={item.code} className="lobby-item">
                      <div className="lobby-item-meta">
                        <span className="lobby-item-name">{item.name}</span>
                        <span className="lobby-item-sub">
                          {item.code} · {item.playerCount}/{item.maxPlayers} players ·{' '}
                          {item.phase === 'playing' ? 'In Game' : 'Waiting'}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="eg-btn sm primary"
                        onClick={() => void joinLobby(item.code)}
                        disabled={item.playerCount >= item.maxPlayers}
                      >
                        {item.playerCount >= item.maxPlayers ? 'Full' : 'Join'}
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="room-banner">
              <div>
                <div style={{ fontSize: 16, fontWeight: 600 }}>{currentLobby.name}</div>
                <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                  {currentLobby.players.length}/{currentLobby.maxPlayers} players · Share the code so friends can join
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  type="button"
                  className="code-chip"
                  onClick={() => void copyCode(currentLobby.code)}
                  title="Copy lobby code"
                >
                  {copiedCode ? 'COPIED!' : currentLobby.code}
                </button>
                <button type="button" className="eg-btn danger sm" onClick={leaveLobby}>
                  Leave
                </button>
              </div>
            </div>

            <div className="lobby-grid">
              <div className="lobby-panel">
                <h2 className="panel-title">
                  <span>Players</span>
                  <span style={{ fontSize: 12, color: 'var(--text-3)' }}>Colored Cube Spawn</span>
                </h2>

                <div className="player-roster">
                  {currentLobby.players.map((p) => (
                    <div key={p.id} className="player-row">
                      <div className="player-id">
                        <span className="player-cube-dot" style={{ backgroundColor: p.color }} />
                        <span style={{ fontWeight: 500 }}>
                          {p.name}
                          {p.id === localPlayer?.id ? ' (You)' : ''}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {p.isHost && <span className="badge host">Host</span>}
                        <span className={`badge ${p.ready ? 'ready' : ''}`}>{p.ready ? 'Ready' : 'Waiting'}</span>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="form-row" style={{ marginTop: 'auto', justifyContent: 'space-between' }}>
                  {!isHost ? (
                    <button type="button" className="eg-btn" style={{ flex: 1 }} onClick={toggleReady}>
                      {localPlayer?.ready ? 'Unready' : 'Ready Up'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="eg-btn primary"
                      style={{ flex: 1 }}
                      onClick={() => void startGame()}
                    >
                      Start Game ({currentLobby.players.length}{' '}
                      {currentLobby.players.length === 1 ? 'Cube' : 'Cubes'})
                    </button>
                  )}
                </div>
              </div>

              <div className="lobby-panel">
                <h2 className="panel-title">Lobby Chat</h2>
                <div className="chat-feed">
                  {currentLobby.chat.length === 0 ? (
                    <div style={{ color: 'var(--text-3)', fontSize: 12 }}>Say hello before entering the world...</div>
                  ) : (
                    currentLobby.chat.map((msg) => (
                      <div key={msg.id} className="chat-msg">
                        <span className="chat-author" style={{ color: msg.senderColor }}>
                          {msg.senderName}:
                        </span>
                        <span>{msg.text}</span>
                      </div>
                    ))
                  )}
                  <div ref={chatEndRef} />
                </div>

                <form onSubmit={handleChat} className="form-row">
                  <input
                    className="eg-input"
                    maxLength={300}
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder="Type a message..."
                  />
                  <button type="submit" className="eg-btn">
                    Send
                  </button>
                </form>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
