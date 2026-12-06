import type { NextFunction, Request, Response } from 'express';

interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  message: string;
}

interface Bucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter({ windowMs, maxRequests, message }: RateLimiterOptions) {
  const buckets = new Map<string, Bucket>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const existing = buckets.get(ip);

    if (!existing || existing.resetAt <= now) {
      buckets.set(ip, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    if (existing.count >= maxRequests) {
      const retrySeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retrySeconds));
      res.status(429).json({ error: message });
      return;
    }

    existing.count += 1;
    next();
  };
}

export const orderRateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 5,
  message: 'Has enviado demasiados pedidos seguidos. Por favor espera unos minutos antes de intentar nuevamente.',
});

export const loginRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  message: 'Demasiados intentos de inicio de sesión. Espera 15 minutos e intenta nuevamente.',
});
