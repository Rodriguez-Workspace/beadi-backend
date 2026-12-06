import { Hono } from 'hono';
import { z } from 'zod';
import {
  type AppVariables,
  ensureInitialAdmin,
  getAuthSecret,
  requireAdmin,
  signAdminToken,
  verifyPassword,
} from '../lib/auth';
import { loginRateLimiter } from '../lib/rateLimit';

export const authRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const loginSchema = z.object({
  email: z.string().trim().email('Correo inválido.').max(120, 'Correo demasiado largo.'),
  password: z.string().min(1, 'Ingresa tu contraseña.').max(128, 'Contraseña inválida.'),
});

authRoutes.post('/login', loginRateLimiter, async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON inválido en la solicitud.' }, 400);
  }

  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Credenciales inválidas.' }, 400);
  }

  await ensureInitialAdmin(c.env);

  const email = parsed.data.email.toLowerCase();
  const user = await c.env.DB.prepare(
    'SELECT id, email, password_hash, name FROM admin_users WHERE email = ?'
  )
    .bind(email)
    .first<{ id: number; email: string; password_hash: string; name: string }>();

  if (!user || !(await verifyPassword(parsed.data.password, user.password_hash))) {
    return c.json({ error: 'Correo o contraseña incorrectos.' }, 401);
  }

  const token = await signAdminToken(
    { id: user.id, email: user.email, name: user.name },
    getAuthSecret(c.env)
  );

  return c.json({
    token,
    admin: {
      id: user.id,
      email: user.email,
      name: user.name,
    },
  });
});

authRoutes.get('/me', requireAdmin, (c) => {
  const admin = c.get('admin');
  return c.json({
    admin: {
      id: admin.sub,
      email: admin.email,
      name: admin.name,
    },
  });
});
