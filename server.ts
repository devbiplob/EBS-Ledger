import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config();
import express, { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { ensureStorageDirectories } from './src/server/config/env.ts';
import { getDb } from './src/server/db/index.ts';
import { ensureEnvDemoReviewer } from './src/server/middleware/auth.ts';
import { resumeInterruptedJobs } from './src/server/queue/jobQueue.ts';
import { apiRouter } from './src/server/routes/api.ts';

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  ensureStorageDirectories();
  const db = await getDb();
  await ensureEnvDemoReviewer();
  await resumeInterruptedJobs();
  console.log(`Database engine ready: ${db.isPostgres ? 'PostgreSQL' : 'SQLite'}`);

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  const configuredOrigins = (process.env.CORS_ORIGIN || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const isOriginAllowed = (origin: string): boolean => {
    const clean = origin.replace(/\/+$/, '');
    if (configuredOrigins.includes('*')) return true;
    return configuredOrigins.some((pattern) => {
      if (pattern === clean) return true;
      if (pattern.startsWith('https://*.')) {
        const suffix = pattern.slice('https://*'.length);
        return clean.startsWith('https://') && clean.endsWith(suffix);
      }
      return false;
    });
  };

  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin && isOriginAllowed(origin)) {
      res.setHeader('Access-Control-Allow-Origin', configuredOrigins.includes('*') ? '*' : origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      if (req.method === 'OPTIONS') {
        res.sendStatus(204);
        return;
      }
    }
    next();
  });

  app.use('/api', apiRouter);

  // Return JSON 404 for unmatched /api routes instead of falling through to SPA HTML
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Centralized API error handler
  app.use('/api', (err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('API Error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      app.get('/', (_req, res) => {
        res.json({
          service: 'EBS - Ledger API',
          status: 'running',
          health: '/api/health',
        });
      });
    }
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`EBS - Ledger server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
