import { DurableObject } from 'cloudflare:workers';

/**
 * Coordinates real-time catalog, collection, settings, and order updates
 * via hibernatable WebSockets so storefronts refresh without reloading.
 */
export class CatalogHub extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade.', { status: 426 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.ctx.acceptWebSocket(server);
    server.send(JSON.stringify({ event: 'connected', ts: Date.now() }));

    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (message === 'ping') {
      try {
        ws.send('pong');
      } catch {
        // ignore broken socket
      }
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  webSocketError(ws: WebSocket): void {
    try {
      ws.close(1011, 'WebSocket error');
    } catch {
      // already closed
    }
  }

  /**
   * Broadcasts an event payload to all connected WebSocket clients.
   */
  async broadcast(event: string, payload: Record<string, unknown> = {}): Promise<void> {
    const msg = JSON.stringify({ event, payload, ts: Date.now() });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(msg);
      } catch {
        try {
          ws.close(1011, 'Send failed');
        } catch {
          // ignore
        }
      }
    }
  }
}
