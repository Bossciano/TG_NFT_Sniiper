import { EventEmitter } from 'events';
import { config } from './config.js';
import { openSeaClient } from './opensea.js';
import { NFTListing, WatchedCollection } from './types.js';

// OpenSea Stream API uses Phoenix channels over WebSocket
// We implement a lightweight client without the official SDK
// to avoid heavy dependencies and have full control.

interface PhoenixMessage {
  topic: string;
  event: string;
  payload: Record<string, unknown>;
  ref: string | null;
}

export class StreamListener extends EventEmitter {
  private ws: import('ws').WebSocket | null = null;
  private watchedSlugs: Set<string> = new Set();
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private ref = 0;
  private isConnected = false;

  // ── Public API ──────────────────────────────────────────────────────────────

  watchCollection(slug: string): void {
    this.watchedSlugs.add(slug);
    if (this.isConnected) {
      this.subscribeToCollection(slug);
    }
  }

  unwatchCollection(slug: string): void {
    this.watchedSlugs.delete(slug);
    if (this.isConnected) {
      this.unsubscribeFromCollection(slug);
    }
  }

  async connect(): Promise<void> {
    console.log('[Stream] Connecting to OpenSea Stream API...');
    const WebSocket = (await import('ws')).default;

    const url = `${config.opensea.streamUrl}/websocket?token=${config.opensea.apiKey}&vsn=2.0.0`;
    this.ws = new WebSocket(url);

    this.ws.on('open', () => {
      console.log('[Stream] Connected!');
      this.isConnected = true;
      this.startHeartbeat();

      // Subscribe to all currently watched collections
      for (const slug of this.watchedSlugs) {
        this.subscribeToCollection(slug);
      }
    });

    this.ws.on('message', (data: Buffer) => {
      this.handleMessage(data.toString());
    });

    this.ws.on('close', () => {
      console.log('[Stream] Connection closed. Reconnecting in 5s...');
      this.isConnected = false;
      this.stopHeartbeat();
      this.scheduleReconnect();
    });

    this.ws.on('error', (err: Error) => {
      console.error('[Stream] WebSocket error:', err.message);
    });
  }

  disconnect(): void {
    this.isConnected = false;
    this.stopHeartbeat();
    if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
    this.ws?.close();
    this.ws = null;
  }

  // ── Private ──────────────────────────────────────────────────────────────────

  private subscribeToCollection(slug: string): void {
    this.send({
      topic: `collection:${slug}`,
      event: 'phx_join',
      payload: {},
      ref: String(++this.ref),
    });
    console.log(`[Stream] Subscribed to collection: ${slug}`);
  }

  private unsubscribeFromCollection(slug: string): void {
    this.send({
      topic: `collection:${slug}`,
      event: 'phx_leave',
      payload: {},
      ref: String(++this.ref),
    });
  }

  private send(msg: PhoenixMessage): void {
    if (this.ws?.readyState === 1) { // OPEN
      this.ws.send(JSON.stringify([msg.ref, msg.ref, msg.topic, msg.event, msg.payload]));
    }
  }

  private async handleMessage(raw: string): Promise<void> {
    try {
      // Phoenix frame: [join_ref, ref, topic, event, payload]
      const [, , topic, event, payload] = JSON.parse(raw) as [
        string | null,
        string | null,
        string,
        string,
        Record<string, unknown>
      ];

      if (event === 'item_listed') {
        const listing = await openSeaClient.parseStreamEvent({ topic, payload });
        if (listing) {
          this.emit('listing', listing);
        }
      }
    } catch {
      // Ignore parse errors from non-standard frames
    }
  }

  private startHeartbeat(): void {
    this.heartbeatInterval = setInterval(() => {
      this.send({
        topic: 'phoenix',
        event: 'heartbeat',
        payload: {},
        ref: String(++this.ref),
      });
    }, 30_000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  private scheduleReconnect(): void {
    this.reconnectTimeout = setTimeout(() => {
      this.connect().catch(console.error);
    }, 5_000);
  }
}

// ── Deduplication cache (in-memory, TTL 60s) ──────────────────────────────────

export class ListingCache {
  private seen: Map<string, number> = new Map();
  private readonly TTL = 60_000; // 60 seconds

  isDuplicate(orderHash: string): boolean {
    const seen = this.seen.get(orderHash);
    if (!seen) return false;
    if (Date.now() - seen > this.TTL) {
      this.seen.delete(orderHash);
      return false;
    }
    return true;
  }

  mark(orderHash: string): void {
    this.seen.set(orderHash, Date.now());
    // Prune old entries periodically
    if (this.seen.size > 10_000) {
      const cutoff = Date.now() - this.TTL;
      for (const [key, ts] of this.seen) {
        if (ts < cutoff) this.seen.delete(key);
      }
    }
  }
}

export const streamListener = new StreamListener();
export const listingCache = new ListingCache();
