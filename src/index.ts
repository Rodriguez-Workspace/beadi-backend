import 'dotenv/config';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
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

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(null, true); // permitir en desarrollo local si cambia puerto
      }
    },
    credentials: true,
  })
);
app.use(express.json({ limit: '2mb' }));

// Servir imágenes subidas y assets semilla
app.use('/uploads', express.static(path.resolve('uploads')));

app.use('/api', publicRouter);
app.use('/api/auth', authRouter);
app.use('/api/admin', adminRouter);

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  res.status(400).json({ error: err.message || 'Error en la solicitud.' });
});

app.listen(PORT, () => {
  console.log(`beadi-backend escuchando en http://localhost:${PORT}`);
});
