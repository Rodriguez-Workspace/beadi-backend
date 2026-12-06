import type { Context, Next } from 'hono';

interface RateLimiterOptions {
  prefix: string;
  windowMs: number;
  maxRequests: number;
  message: string;
}

/**
 * Checks and increments a D1-backed rate limit bucket.
 */
export async function checkRateLimit(
  db: D1Database,
  bucketKey: string,
  windowMs: number,
  maxRequests: number
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const now = Date.now();
  const row = await db
    .prepare('SELECT count, reset_at FROM rate_limits WHERE key = ?')
    .bind(bucketKey)
    .first<{ count: number; reset_at: number }>();

  if (!row || Number(row.reset_at) <= now) {
    await db
      .prepare(
        `INSERT INTO rate_limits (key, count, reset_at)
         VALUES (?, 1, ?)
         ON CONFLICT(key) DO UPDATE SET count = 1, reset_at = excluded.reset_at`
      )
      .bind(bucketKey, now + windowMs)
      .run();
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (Number(row.count) >= maxRequests) {
    const retryAfterSeconds = Math.max(1, Math.ceil((Number(row.reset_at) - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  await db
    .prepare('UPDATE rate_limits SET count = count + 1 WHERE key = ?')
    .bind(bucketKey)
    .run();

  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * Creates a Hono middleware enforcing a D1-backed rate limit per client IP.
 */
export function createRateLimiter({
  prefix,
  windowMs,
  maxRequests,
  message,
}: RateLimiterOptions) {
  return async (c: Context<{ Bindings: Env }>, next: Next): Promise<Response | void> => {
    const ip =
      c.req.header('CF-Connecting-IP') ||
      c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ||
      'local';

    const result = await checkRateLimit(c.env.DB, `${prefix}:${ip}`, windowMs, maxRequests);
    if (!result.allowed) {
      c.header('Retry-After', String(result.retryAfterSeconds));
      return c.json({ error: message }, 429);
    }

    await next();
  };
}

export const orderRateLimiter = createRateLimiter({
  prefix: 'orders',
  windowMs: 10 * 60 * 1000,
  maxRequests: 5,
  message:
    'Has enviado demasiados pedidos seguidos. Por favor espera unos minutos antes de intentar nuevamente.',
});

export const loginRateLimiter = createRateLimiter({
  prefix: 'login',
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  message: 'Demasiados intentos de inicio de sesión. Espera 15 minutos e intenta nuevamente.',
});
