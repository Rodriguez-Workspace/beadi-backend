import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db/database.js';
import {
  AuthenticatedRequest,
  requireAdmin,
  signAdminToken,
  verifyPassword,
} from '../lib/auth.js';
import { loginRateLimiter } from '../lib/rateLimit.js';

export const authRouter = Router();

const loginSchema = z.object({
  email: z.string().trim().email('Correo inválido.').max(120, 'Correo demasiado largo.'),
  password: z.string().min(1, 'Ingresa tu contraseña.').max(128, 'Contraseña inválida.'),
});

authRouter.post('/login', loginRateLimiter, (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Credenciales inválidas.' });
    return;
  }

  const email = parsed.data.email.toLowerCase();
  const user = db
    .prepare('SELECT id, email, password_hash, name FROM admin_users WHERE email = ?')
    .get(email) as
    | { id: number; email: string; password_hash: string; name: string }
    | undefined;

  if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
    res.status(401).json({ error: 'Correo o contraseña incorrectos.' });
    return;
  }

  const token = signAdminToken({ id: user.id, email: user.email, name: user.name });
  res.json({
    token,
    admin: {
      id: user.id,
      email: user.email,
      name: user.name,
    },
  });
});

authRouter.get('/me', requireAdmin, (req: AuthenticatedRequest, res) => {
  res.json({
    admin: {
      id: req.admin!.sub,
      email: req.admin!.email,
      name: req.admin!.name,
    },
  });
});
