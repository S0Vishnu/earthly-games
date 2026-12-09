import type { ReactNode } from 'react';
import { GameProvider } from './GameContext';
import { LobbyProvider } from './LobbyContext';
import { PlatformProvider } from './PlatformContext';
import { SocketProvider } from './SocketContext';

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <PlatformProvider>
      <SocketProvider>
        <LobbyProvider>
          <GameProvider>{children}</GameProvider>
        </LobbyProvider>
      </SocketProvider>
    </PlatformProvider>
  );
}
