import type { GamePlayer, LobbyState, PlayerTransform } from './types.js';

function createSpawnTransform(index: number, total: number): PlayerTransform {
  if (total <= 1) {
    return { x: 0, y: 0.5, z: 0, yaw: 0, pitch: 0.25, vy: 0, onGround: true, isSprinting: false };
  }
  const radius = Math.min(8, Math.max(2.5, total * 0.9));
  const angle = (index / total) * Math.PI * 2;
  return {
    x: Number((Math.cos(angle) * radius).toFixed(3)),
    y: 0.5,
    z: Number((Math.sin(angle) * radius).toFixed(3)),
    yaw: angle + Math.PI,
    pitch: 0.25,
    vy: 0,
    onGround: true,
    isSprinting: false,
  };
}

export class GameRoomManager {
  private rooms = new Map<string, Map<string, GamePlayer>>();

  startRoom(lobby: LobbyState): GamePlayer[] {
    const playersMap = new Map<string, GamePlayer>();
    const total = lobby.players.length;
    lobby.players.forEach((p, idx) => {
      playersMap.set(p.id, {
        ...p,
        transform: createSpawnTransform(idx, total),
      });
    });
    this.rooms.set(lobby.code, playersMap);
    return Array.from(playersMap.values());
  }

  addLateJoiner(code: string, lobbyPlayer: LobbyState['players'][number]): GamePlayer | null {
    const room = this.rooms.get(code);
    if (!room) return null;
    const player: GamePlayer = {
      ...lobbyPlayer,
      transform: createSpawnTransform(room.size, room.size + 1),
    };
    room.set(player.id, player);
    return player;
  }

  getRoomPlayers(code: string): GamePlayer[] {
    const room = this.rooms.get(code);
    return room ? Array.from(room.values()) : [];
  }

  updateTransform(code: string, playerId: string, transform: PlayerTransform): boolean {
    const room = this.rooms.get(code);
    const player = room?.get(playerId);
    if (!player) return false;
    player.transform = transform;
    return true;
  }

  removePlayer(code: string, playerId: string): void {
    const room = this.rooms.get(code);
    if (!room) return;
    room.delete(playerId);
    if (room.size === 0) this.rooms.delete(code);
  }

  deleteRoom(code: string): void {
    this.rooms.delete(code);
  }
}
