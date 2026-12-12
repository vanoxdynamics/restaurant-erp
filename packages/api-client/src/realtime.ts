import { WS_CHANNELS } from '@repo/shared-utils';
import { AccessBlockedError, apiClient, RestaurantApiClient } from './client';

export type RealtimeEventHandler = (event: any) => void;

/** The server closes a stream with this when its business is locked, but also when the person may not use that branch or topic. */
const CLOSE_FORBIDDEN = 4403;

/** The server's wording for everyone but the owner, for a revoked stream whose reason could not be asked over REST. */
const INACTIVE_MESSAGE = "This business's account is inactive. Please contact the owner.";

export class RealtimeChannelClient {
  private wsUrl: string;
  private sockets: Map<string, WebSocket> = new Map();
  private listeners: Map<string, Set<RealtimeEventHandler>> = new Map();
  private reconnectTimers: Map<string, any> = new Map();

  constructor(
    wsBaseUrl: string = 'ws://localhost:8000',
    private api: Pick<RestaurantApiClient, 'getMe' | 'reportAccessBlocked'> = apiClient,
  ) {
    this.wsUrl = wsBaseUrl;
  }

  subscribe(channelId: string, handler: RealtimeEventHandler): () => void {
    if (!this.listeners.has(channelId)) {
      this.listeners.set(channelId, new Set());
    }
    this.listeners.get(channelId)!.add(handler);

    this.connectChannel(channelId);

    return () => {
      const channelListeners = this.listeners.get(channelId);
      if (channelListeners) {
        channelListeners.delete(handler);
        if (channelListeners.size === 0) {
          this.disconnectChannel(channelId);
        }
      }
    };
  }

  private connectChannel(channelId: string) {
    if (this.sockets.has(channelId)) return;

    try {
      const url = `${this.wsUrl}/ws/channels/${encodeURIComponent(channelId)}`;
      const ws = new WebSocket(url);
      let revoked = false;

      ws.onmessage = (event) => {
        let data: any;
        try {
          data = JSON.parse(event.data);
        } catch {
          data = event.data;
        }
        if (data?.type === 'access.revoked' && !revoked) {
          revoked = true;
          void this.confirmLock(true);
        }
        this.emit(channelId, data);
      };

      ws.onclose = (event) => {
        this.sockets.delete(channelId);
        // A refused stream would only be refused again: no reconnect. Subscribing again (after signing in) opens a new one.
        if (revoked) return;
        if (event?.code === CLOSE_FORBIDDEN) return void this.confirmLock(false);
        this.scheduleReconnect(channelId);
      };

      ws.onerror = () => {
        // Fallback gracefully without throwing uncaught exceptions in mobile
        ws.close();
      };

      this.sockets.set(channelId, ws);
    } catch {
      this.scheduleReconnect(channelId);
    }
  }

  /**
   * A stream was refused. Ask over REST, which raises the lock itself with the wording meant for this person. Close code 4403
   * alone may only mean "not your branch or topic", so without a lock answer nothing happens; after `access.revoked` the lock is
   * certain, and is reported even when REST cannot say more (offline, or the session was revoked with it).
   */
  private async confirmLock(certain: boolean): Promise<void> {
    try {
      await this.api.getMe();
    } catch (error) {
      if (error instanceof AccessBlockedError) return;
    }
    if (certain) {
      this.api.reportAccessBlocked(new AccessBlockedError('organization_suspended', INACTIVE_MESSAGE, { reason: 'inactive' }));
    }
  }

  private scheduleReconnect(channelId: string) {
    if (this.reconnectTimers.has(channelId)) return;

    const timer = setTimeout(() => {
      this.reconnectTimers.delete(channelId);
      if (this.listeners.has(channelId) && this.listeners.get(channelId)!.size > 0) {
        this.connectChannel(channelId);
      }
    }, 5000);

    this.reconnectTimers.set(channelId, timer);
  }

  private disconnectChannel(channelId: string) {
    const ws = this.sockets.get(channelId);
    if (ws) {
      ws.close();
      this.sockets.delete(channelId);
    }
    const timer = this.reconnectTimers.get(channelId);
    if (timer) {
      clearTimeout(timer);
      this.reconnectTimers.delete(channelId);
    }
  }

  emit(channelId: string, data: any) {
    const handlers = this.listeners.get(channelId);
    if (handlers) {
      handlers.forEach((h) => {
        try {
          h(data);
        } catch (e) {
          console.error(`Error in realtime handler for ${channelId}:`, e);
        }
      });
    }
  }

  send(channelId: string, payload: any) {
    const ws = this.sockets.get(channelId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }
}

export const realtimeClient = new RealtimeChannelClient();
