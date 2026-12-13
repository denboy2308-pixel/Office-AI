import { getFreshIdToken, getPreviewMemberHeader } from './firebase.ts';
import type { RealtimeDeltaEvent } from '../shared/types.ts';

type Listener = (event: RealtimeDeltaEvent) => void;

class RealtimeClient {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private reconnectTimer: number | null = null;
  private active = false;
  private authenticated = false;
  private pendingQueue: Array<Record<string, unknown>> = [];

  async connect() {
    this.active = true;
    this.authenticated = false;
    this.cleanupSocket();

    try {
      const token = await getFreshIdToken();
      const preview = getPreviewMemberHeader();
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      // Never send Firebase ID token in URL query string; authenticate via first-frame message
      const wsUrl = `${protocol}//${window.location.host}/ws`;
      const socket = new WebSocket(wsUrl);
      this.ws = socket;

      socket.onopen = () => {
        try {
          socket.send(
            JSON.stringify({
              type: 'auth',
              token,
              preview: preview !== null ? String(preview) : null,
            }),
          );
        } catch {
          // ignore send errors on closing socket
        }
      };

      socket.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(String(evt.data)) as RealtimeDeltaEvent;
          if (parsed.type === 'connected') {
            this.authenticated = true;
            this.flushQueue();
          }
          this.listeners.forEach((fn) => fn(parsed));
        } catch {
          // ignore malformed messages
        }
      };

      socket.onclose = () => {
        this.authenticated = false;
        if (this.active && !this.reconnectTimer) {
          this.reconnectTimer = window.setTimeout(() => {
            this.reconnectTimer = null;
            if (this.active) {
              void this.connect();
            }
          }, 3000);
        }
      };
    } catch {
      this.authenticated = false;
      if (this.active && !this.reconnectTimer) {
        this.reconnectTimer = window.setTimeout(() => {
          this.reconnectTimer = null;
          if (this.active) {
            void this.connect();
          }
        }, 4000);
      }
    }
  }

  disconnect() {
    this.active = false;
    this.authenticated = false;
    this.pendingQueue = [];
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupSocket();
  }

  private flushQueue() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.authenticated) return;
    while (this.pendingQueue.length > 0) {
      const next = this.pendingQueue.shift();
      if (next) {
        try {
          this.ws.send(JSON.stringify(next));
        } catch {
          break;
        }
      }
    }
  }

  private cleanupSocket() {
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  send(payload: Record<string, unknown>) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.authenticated) {
      this.ws.send(JSON.stringify(payload));
    } else if (this.active) {
      this.pendingQueue.push(payload);
      if (this.pendingQueue.length > 20) {
        this.pendingQueue.shift();
      }
    }
  }
}

export const realtimeClient = new RealtimeClient();
