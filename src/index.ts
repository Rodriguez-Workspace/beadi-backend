import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { adminRoutes } from './routes/admin';
import { authRoutes } from './routes/auth';
import { publicRoutes } from './routes/public';

export { CatalogHub } from './durable/CatalogHub';

const app = new Hono<{ Bindings: Env }>();

function matchesCorsPattern(origin: string, allowedList: string[]): boolean {
  for (const pattern of allowedList) {
    if (pattern === '*') return true;
    if (pattern === origin) return true;
    if (pattern.includes('*')) {
      const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^.]+');
      if (new RegExp(`^${escaped}$`).test(origin)) {
        return true;
      }
    }
  }
  return false;
}

app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
});

app.use('*', (c, next) => {
  const allowedList = (
    c.env.CORS_ORIGINS || 'http://localhost:3000,http://localhost:3001,https://*.vercel.app'
  )
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  const middleware = cors({
    origin: (origin) => {
      if (!origin) return '*';
      return matchesCorsPattern(origin, allowedList) ? origin : '';
    },
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
    credentials: true,
  });

  return middleware(c, next);
});

// Servir imágenes subidas desde R2
app.get('/uploads/*', async (c) => {
  const prefix = '/uploads/';
  const rawPath = c.req.path.startsWith(prefix) ? c.req.path.slice(prefix.length) : '';
  const key = decodeURIComponent(rawPath);

  if (!key || key.includes('..') || !/^[a-zA-Z0-9/_\-.]+$/.test(key)) {
    return c.json({ error: 'Archivo no válido.' }, 400);
  }

  const obj = await c.env.UPLOADS.get(key);
  if (!obj) {
    return c.json({ error: 'Imagen no encontrada.' }, 404);
  }

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/octet-stream');
  }
  headers.set('ETag', obj.httpEtag);
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('Access-Control-Allow-Origin', '*');

  return new Response(obj.body, { headers });
});

// WebSocket en tiempo real vía Durable Object CatalogHub
app.get('/api/ws', (c) => {
  const stub = c.env.CATALOG_HUB.getByName('global-store');
  return stub.fetch(c.req.raw);
});

app.route('/api', publicRoutes);
app.route('/api/auth', authRoutes);
app.route('/api/admin', adminRoutes);

app.onError((err, c) => {
  console.error(
    JSON.stringify({
      message: 'unhandled worker error',
      path: c.req.path,
      method: c.req.method,
      error: err instanceof Error ? err.message : String(err),
    })
  );
  const message = err instanceof Error ? err.message : 'Error en la solicitud.';
  return c.json({ error: message }, 500);
});

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<Env>;
