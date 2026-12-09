import crypto from 'node:crypto';
import type { ChatMessage, LobbyPlayer, LobbyState, PublicLobbySummary } from './types.js';

export const DEFAULT_PLAYER_COLORS = [
  '#3fe0d0',
  '#ff6b6b',
  '#ffd166',
  '#6ee7b7',
  '#60a5fa',
  '#c084fc',
  '#fb923c',
  '#f472b6',
  '#a3e635',
  '#38bdf8',
  '#f87171',
  '#e2e8f0',
];

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function sanitizeName(raw: string | undefined, fallback: string): string {
  const trimmed = (raw ?? '').trim().slice(0, 20);
  return trimmed || fallback;
}

function sanitizeColor(raw: string | undefined, fallback: string): string {
  if (raw && /^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
  return fallback;
}

export class LobbyManager {
  private lobbies = new Map<string, LobbyState>();
  private playerLobby = new Map<string, string>();

  private generateCode(): string {
    for (let attempt = 0; attempt < 32; attempt++) {
      let code = '';
      for (let i = 0; i < 6; i++) {
        code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
      }
      if (!this.lobbies.has(code)) return code;
    }
    return crypto.randomBytes(3).toString('hex').toUpperCase();
  }

  private nextAvailableColor(lobby: LobbyState | null): string {
    if (!lobby) return DEFAULT_PLAYER_COLORS[0];
    const used = new Set(lobby.players.map((p) => p.color.toLowerCase()));
    const free = DEFAULT_PLAYER_COLORS.find((c) => !used.has(c.toLowerCase()));
    return free ?? DEFAULT_PLAYER_COLORS[lobby.players.length % DEFAULT_PLAYER_COLORS.length];
  }

  getLobby(code: string): LobbyState | undefined {
    return this.lobbies.get(code.toUpperCase());
  }

  getLobbyForPlayer(playerId: string): LobbyState | undefined {
    const code = this.playerLobby.get(playerId);
    return code ? this.lobbies.get(code) : undefined;
  }

  listPublicLobbies(): PublicLobbySummary[] {
    const result: PublicLobbySummary[] = [];
    for (const lobby of this.lobbies.values()) {
      if (!lobby.isPublic) continue;
      const host = lobby.players.find((p) => p.id === lobby.hostId);
      result.push({
        code: lobby.code,
        name: lobby.name,
        playerCount: lobby.players.length,
        maxPlayers: lobby.maxPlayers,
        phase: lobby.phase,
        hostName: host?.name ?? 'Host',
      });
    }
    return result.sort((a, b) => b.playerCount - a.playerCount);
  }

  createLobby(
    playerId: string,
    opts: { playerName?: string; color?: string; lobbyName?: string; isPublic?: boolean; maxPlayers?: number },
  ): LobbyState {
    // Leave any existing lobby first
    this.leaveLobby(playerId);

    const code = this.generateCode();
    const playerName = sanitizeName(opts.playerName, 'Player 1');
    const color = sanitizeColor(opts.color, DEFAULT_PLAYER_COLORS[0]);
    const lobbyName = sanitizeName(opts.lobbyName, `${playerName}'s World`);
    const maxPlayers = Math.min(16, Math.max(2, opts.maxPlayers ?? 12));

    const host: LobbyPlayer = {
      id: playerId,
      name: playerName,
      color,
      ready: true,
      isHost: true,
    };

    const lobby: LobbyState = {
      code,
      name: lobbyName,
      isPublic: opts.isPublic ?? true,
      maxPlayers,
      hostId: playerId,
      phase: 'lobby',
      players: [host],
      chat: [],
      createdAt: Date.now(),
    };

    this.lobbies.set(code, lobby);
    this.playerLobby.set(playerId, code);
    return lobby;
  }

  joinLobby(
    playerId: string,
    codeInput: string,
    opts: { playerName?: string; color?: string },
  ): { ok: true; lobby: LobbyState } | { ok: false; error: string } {
    const code = codeInput.trim().toUpperCase();
    const lobby = this.lobbies.get(code);
    if (!lobby) return { ok: false, error: `Lobby "${code}" not found.` };

    const existing = lobby.players.find((p) => p.id === playerId);
    if (existing) return { ok: true, lobby };

    if (lobby.players.length >= lobby.maxPlayers) {
      return { ok: false, error: 'Lobby is full.' };
    }

    this.leaveLobby(playerId);

    const fallbackName = `Player ${lobby.players.length + 1}`;
    const player: LobbyPlayer = {
      id: playerId,
      name: sanitizeName(opts.playerName, fallbackName),
      color: sanitizeColor(opts.color, this.nextAvailableColor(lobby)),
      ready: false,
      isHost: false,
    };

    lobby.players.push(player);
    this.playerLobby.set(playerId, code);
    return { ok: true, lobby };
  }

  leaveLobby(playerId: string): { code: string; lobby: LobbyState | null; removedPlayerId: string } | null {
    const code = this.playerLobby.get(playerId);
    if (!code) return null;
    this.playerLobby.delete(playerId);

    const lobby = this.lobbies.get(code);
    if (!lobby) return null;

    lobby.players = lobby.players.filter((p) => p.id !== playerId);
    if (lobby.players.length === 0) {
      this.lobbies.delete(code);
      return { code, lobby: null, removedPlayerId: playerId };
    }

    if (lobby.hostId === playerId) {
      lobby.hostId = lobby.players[0].id;
      lobby.players[0].isHost = true;
      lobby.players[0].ready = true;
    }

    return { code, lobby, removedPlayerId: playerId };
  }

  updatePlayer(
    playerId: string,
    patch: { name?: string; color?: string; ready?: boolean },
  ): LobbyState | null {
    const lobby = this.getLobbyForPlayer(playerId);
    if (!lobby) return null;
    const player = lobby.players.find((p) => p.id === playerId);
    if (!player) return null;

    if (patch.name !== undefined) player.name = sanitizeName(patch.name, player.name);
    if (patch.color !== undefined) player.color = sanitizeColor(patch.color, player.color);
    if (patch.ready !== undefined) player.ready = Boolean(patch.ready);

    return lobby;
  }

  addChatMessage(playerId: string, text: string): { lobby: LobbyState; message: ChatMessage } | null {
    const lobby = this.getLobbyForPlayer(playerId);
    if (!lobby) return null;
    const player = lobby.players.find((p) => p.id === playerId);
    if (!player) return null;

    const clean = text.trim().slice(0, 300);
    if (!clean) return null;

    const message: ChatMessage = {
      id: crypto.randomUUID(),
      senderId: player.id,
      senderName: player.name,
      senderColor: player.color,
      text: clean,
      timestamp: Date.now(),
    };

    lobby.chat.push(message);
    if (lobby.chat.length > 50) lobby.chat.shift();
    return { lobby, message };
  }

  setPhase(code: string, phase: 'lobby' | 'playing'): LobbyState | null {
    const lobby = this.lobbies.get(code);
    if (!lobby) return null;
    lobby.phase = phase;
    return lobby;
  }
}
