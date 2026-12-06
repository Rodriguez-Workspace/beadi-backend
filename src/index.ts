import 'dotenv/config';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import multer from 'multer';
import { runSeed } from './db/seed.js';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { publicRouter } from './routes/public.js';

const PORT = Number(process.env.PORT || 4000);
const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:3000,http://localhost:3001')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

// Inicializar esquema y datos iniciales si está vacío
runSeed(false);

const app = express();

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  next();
});

const isProd = process.env.NODE_ENV === 'production';

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin) || !isProd) {
        callback(null, true);
      } else {
        callback(new Error('Origen no permitido por CORS.'));
      }
    },
    credentials: true,
  })
);
app.use(express.json({ limit: '1mb' }));

// Servir imágenes semilla del repositorio y luego imágenes subidas (soporta volumen persistente)
app.use('/uploads/seed', express.static(path.resolve('uploads/seed')));
app.use('/uploads', express.static(path.resolve(process.env.UPLOADS_DIR || 'uploads')));

app.use('/api', publicRouter);
app.use('/api/auth', authRouter);
app.use('/api/admin', adminRouter);

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      res.status(400).json({ error: 'La imagen supera el límite máximo de 5 MB.' });
      return;
    }
    res.status(400).json({ error: 'Error al procesar el archivo adjunto.' });
    return;
  }

  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: 'JSON inválido en la solicitud.' });
    return;
  }

  console.error(err);
  const message = err instanceof Error ? err.message : 'Error en la solicitud.';
  res.status(400).json({ error: message });
});

app.listen(PORT, () => {
  console.log(`beadi-backend escuchando en http://localhost:${PORT}`);
});
