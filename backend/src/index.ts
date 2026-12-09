import 'dotenv/config';
import http from 'node:http';
import cors from 'cors';
import express from 'express';
import { Server } from 'socket.io';
import { LobbyManager } from './lobbies.js';
import { GameRoomManager } from './rooms.js';
import type { PlayerTransform } from './types.js';

const PORT = Number(process.env.PORT ?? 2567);
const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS?.trim() || '*';
const corsOrigin =
  ALLOWED_ORIGINS === '*'
    ? true
    : ALLOWED_ORIGINS.split(',')
        .map((s) => s.trim())
        .filter(Boolean);

const app = express();
app.use(cors({ origin: corsOrigin, credentials: true }));
app.use(express.json());

const lobbies = new LobbyManager();
const rooms = new GameRoomManager();

app.get('/health', (_req, res) => {
  res.json({ ok: true, timestamp: Date.now() });
});

app.get('/api/lobbies', (_req, res) => {
  res.json({ lobbies: lobbies.listPublicLobbies() });
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: corsOrigin,
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

function broadcastPublicLobbies() {
  io.emit('lobbies:list', lobbies.listPublicLobbies());
}

io.on('connection', (socket) => {
  socket.emit('lobbies:list', lobbies.listPublicLobbies());

  socket.on('ping:check', (cb?: (ts: number) => void) => {
    if (typeof cb === 'function') cb(Date.now());
  });

  socket.on('lobbies:refresh', () => {
    socket.emit('lobbies:list', lobbies.listPublicLobbies());
  });

  socket.on(
    'lobby:create',
    (
      payload: { playerName?: string; color?: string; lobbyName?: string; isPublic?: boolean; maxPlayers?: number },
      cb?: (res: { ok: boolean; lobby?: ReturnType<LobbyManager['getLobby']>; error?: string }) => void,
    ) => {
      const prev = lobbies.getLobbyForPlayer(socket.id);
      if (prev) socket.leave(prev.code);

      const lobby = lobbies.createLobby(socket.id, payload ?? {});
      socket.join(lobby.code);
      socket.emit('lobby:state', lobby);
      broadcastPublicLobbies();
      cb?.({ ok: true, lobby });
    },
  );

  socket.on(
    'lobby:join',
    (
      payload: { code: string; playerName?: string; color?: string },
      cb?: (res: { ok: boolean; lobby?: ReturnType<LobbyManager['getLobby']>; error?: string }) => void,
    ) => {
      const result = lobbies.joinLobby(socket.id, payload?.code ?? '', {
        playerName: payload?.playerName,
        color: payload?.color,
      });

      if (!result.ok) {
        cb?.({ ok: false, error: result.error });
        return;
      }

      const { lobby } = result;
      socket.join(lobby.code);
      io.to(lobby.code).emit('lobby:state', lobby);

      // If game is already running, spawn the late joiner into the scene too
      if (lobby.phase === 'playing') {
        const joined = lobby.players.find((p) => p.id === socket.id);
        if (joined) {
          const gamePlayer = rooms.addLateJoiner(lobby.code, joined);
          if (gamePlayer) {
            socket.emit('game:started', { code: lobby.code, players: rooms.getRoomPlayers(lobby.code) });
            socket.to(lobby.code).emit('game:player-joined', gamePlayer);
          }
        }
      }

      broadcastPublicLobbies();
      cb?.({ ok: true, lobby });
    },
  );

  socket.on('lobby:leave', () => {
    const left = lobbies.leaveLobby(socket.id);
    if (!left) return;
    socket.leave(left.code);
    rooms.removePlayer(left.code, socket.id);
    socket.emit('lobby:state', null);
    if (left.lobby) {
      io.to(left.code).emit('lobby:state', left.lobby);
      io.to(left.code).emit('game:player-left', { playerId: socket.id });
    }
    broadcastPublicLobbies();
  });

  socket.on('lobby:update-player', (patch: { name?: string; color?: string; ready?: boolean }) => {
    const lobby = lobbies.updatePlayer(socket.id, patch ?? {});
    if (!lobby) return;
    io.to(lobby.code).emit('lobby:state', lobby);
    broadcastPublicLobbies();
  });

  socket.on('lobby:chat', (payload: { text: string }) => {
    const added = lobbies.addChatMessage(socket.id, payload?.text ?? '');
    if (!added) return;
    io.to(added.lobby.code).emit('lobby:chat', added.message);
  });

  socket.on('lobby:start', (cb?: (res: { ok: boolean; error?: string }) => void) => {
    const lobby = lobbies.getLobbyForPlayer(socket.id);
    if (!lobby) {
      cb?.({ ok: false, error: 'You are not in a lobby.' });
      return;
    }
    if (lobby.hostId !== socket.id) {
      cb?.({ ok: false, error: 'Only the host can start the game.' });
      return;
    }

    lobbies.setPhase(lobby.code, 'playing');
    const gamePlayers = rooms.startRoom(lobby);
    io.to(lobby.code).emit('lobby:state', lobby);
    io.to(lobby.code).emit('game:started', { code: lobby.code, players: gamePlayers });
    broadcastPublicLobbies();
    cb?.({ ok: true });
  });

  socket.on('game:return-to-lobby', () => {
    const lobby = lobbies.getLobbyForPlayer(socket.id);
    if (!lobby || lobby.hostId !== socket.id) return;
    lobbies.setPhase(lobby.code, 'lobby');
    rooms.deleteRoom(lobby.code);
    io.to(lobby.code).emit('lobby:state', lobby);
    io.to(lobby.code).emit('game:ended', { code: lobby.code });
    broadcastPublicLobbies();
  });

  socket.on('player:move', (transform: PlayerTransform) => {
    const lobby = lobbies.getLobbyForPlayer(socket.id);
    if (!lobby || lobby.phase !== 'playing') return;
    if (!transform || typeof transform.x !== 'number') return;
    rooms.updateTransform(lobby.code, socket.id, transform);
    socket.to(lobby.code).emit('player:moved', {
      playerId: socket.id,
      transform,
    });
  });

  socket.on('disconnect', () => {
    const left = lobbies.leaveLobby(socket.id);
    if (!left) return;
    rooms.removePlayer(left.code, socket.id);
    if (left.lobby) {
      io.to(left.code).emit('lobby:state', left.lobby);
      io.to(left.code).emit('game:player-left', { playerId: socket.id });
    }
    broadcastPublicLobbies();
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[earthly-games] multiplayer server listening on http://localhost:${PORT}`);
});
