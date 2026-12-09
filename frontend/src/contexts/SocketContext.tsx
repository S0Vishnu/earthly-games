import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { ConnectionStatus } from '../types/multiplayer';
import { usePlatform } from './PlatformContext';

interface SocketContextValue {
  socket: Socket | null;
  socketId: string | null;
  status: ConnectionStatus;
  error: string | null;
  latencyMs: number | null;
  reconnect: () => void;
}

const SocketContext = createContext<SocketContextValue | null>(null);

export function SocketProvider({ children }: { children: ReactNode }) {
  const { serverUrl } = usePlatform();
  const [socket, setSocket] = useState<Socket | null>(null);
  const [socketId, setSocketId] = useState<string | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [epoch, setEpoch] = useState(0);
  const socketRef = useRef<Socket | null>(null);

  useEffect(() => {
    setStatus('connecting');
    setError(null);

    const nextSocket = io(serverUrl || undefined, {
      transports: ['websocket', 'polling'],
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
    });

    socketRef.current = nextSocket;
    setSocket(nextSocket);

    const measurePing = () => {
      if (!nextSocket.connected) return;
      const sentAt = performance.now();
      nextSocket.emit('ping:check', () => {
        setLatencyMs(Math.round(performance.now() - sentAt));
      });
    };

    nextSocket.on('connect', () => {
      setSocketId(nextSocket.id ?? null);
      setStatus('connected');
      setError(null);
      measurePing();
    });

    nextSocket.on('disconnect', () => {
      setStatus('disconnected');
      setLatencyMs(null);
    });

    nextSocket.on('connect_error', (err) => {
      setStatus('error');
      setError(err?.message || 'Unable to connect to multiplayer server.');
    });

    const pingInterval = window.setInterval(measurePing, 5000);

    return () => {
      window.clearInterval(pingInterval);
      nextSocket.removeAllListeners();
      nextSocket.disconnect();
      socketRef.current = null;
      setSocket(null);
      setSocketId(null);
    };
  }, [serverUrl, epoch]);

  const reconnect = useCallback(() => {
    setEpoch((n) => n + 1);
  }, []);

  return (
    <SocketContext.Provider value={{ socket, socketId, status, error, latencyMs, reconnect }}>
      {children}
    </SocketContext.Provider>
  );
}

export function useSocket(): SocketContextValue {
  const ctx = useContext(SocketContext);
  if (!ctx) throw new Error('useSocket must be used within SocketProvider');
  return ctx;
}
