# Earthly Games

A multiplayer 3D open-world game built with Three.js, React, TypeScript, Socket.io, and Electron — playable in both **Web** browsers and as a **Desktop** application (Windows, macOS, Linux).

## Project Structure

```text
earthly-games/
├── backend/                  # Express + Socket.io multiplayer server
│   ├── src/
│   │   ├── index.ts          # HTTP endpoints & Socket.io server
│   │   ├── lobbies.ts        # Lobby creation, room codes, chat, player profiles
│   │   ├── rooms.ts          # Active game room state & player transform sync
│   │   └── types.ts          # Server & protocol types
│   └── package.json
├── config/                   # Shared game & location configuration
│   └── game.json             # Default port, player colors, movement physics
├── docs/                     # Project & world documentation
├── frontend/                 # Unified Web & Electron Desktop client
│   ├── electron/
│   │   ├── main.ts           # Electron main process
│   │   └── preload.ts        # Context-isolated preload bridge
│   ├── src/
│   │   ├── components/       # LobbyPage & GameHud React UI
│   │   ├── contexts/         # Platform, Socket, Lobby, and Game providers
│   │   ├── core/             # WorldEngine, PlayerCubeManager, PlayerController
│   │   ├── types/            # Shared client multiplayer types
│   │   ├── utils/            # Web/Desktop platform helpers
│   │   ├── world/            # Three.js sky, clouds, terrain, water, weather
│   │   └── main.tsx          # React entry point
│   ├── electron.vite.config.ts
│   ├── vite.config.ts
│   └── package.json
└── package.json              # Root scripts to run backend & client together
```

## Getting Started

1. **Install dependencies**

   ```bash
   npm run install:all
   ```

2. **Run Web App + Multiplayer Server**

   ```bash
   npm run dev
   ```

   - Multiplayer Server: `http://localhost:2567`
   - Web Client: `http://127.0.0.1:5000`

3. **Run Desktop App (Electron) + Multiplayer Server**

   ```bash
   npm run dev:desktop
   ```

## Controls (In-Game)

- **W A S D** — Move
- **Shift** — Fast movement (Sprint)
- **Space** — Jump
- **Arrow Keys / Mouse** — Camera movement (click the world to lock pointer, or drag)
- **Mouse Wheel** — Zoom camera distance
- **Tab** — Toggle players list
