import type { Context } from 'hono';

export type StoreEventType = 'products' | 'collections' | 'settings' | 'orders';

/**
 * Emits a store update event to all connected WebSocket clients via CatalogHub DO.
 */
export async function emitStoreEvent(
  env: Env,
  event: StoreEventType,
  payload: Record<string, unknown> = {}
): Promise<void> {
  try {
    const stub = env.CATALOG_HUB.getByName('global-store');
    await stub.broadcast(event, payload);
  } catch (err) {
    console.error(
      JSON.stringify({
        message: 'failed to emit store event',
        event,
        error: err instanceof Error ? err.message : String(err),
      })
    );
  }
}

/**
 * Schedules a non-blocking store event broadcast using ExecutionContext.waitUntil.
 */
export function scheduleStoreEvent<TEnv extends { Bindings: Env }>(
  c: Context<TEnv>,
  event: StoreEventType,
  payload: Record<string, unknown> = {}
): void {
  const task = emitStoreEvent(c.env, event, payload);
  try {
    c.executionCtx.waitUntil(task);
  } catch {
    void task;
  }
}
