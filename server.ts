import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import { initDatabase, db } from './server/db.ts';
import { apiRouter } from './server/api.ts';
import { seedData } from './server/seed.ts';
import { ensureDecember2026ExactSnapshot } from './server/decemberReconcile.ts';
import { ensureExternalInvoices2026109And110, ensureExternalInvoice2026111 } from './server/externalInvoicesMigration.ts';
import { ensureCleanBillingAddresses } from './server/addressCleanupMigration.ts';
import { ensureBillingCleanup } from './server/billingCleanupMigration.ts';

dotenv.config();

const app = express();

function resolvePort(): number {
  const portArgIdx = process.argv.indexOf('--port');
  if (portArgIdx !== -1 && process.argv[portArgIdx + 1]) {
    return parseInt(process.argv[portArgIdx + 1], 10);
  }
  const portEqArg = process.argv.find((arg) => arg.startsWith('--port='));
  if (portEqArg) {
    return parseInt(portEqArg.split('=')[1], 10);
  }
  if (process.env.PORT) {
    return parseInt(process.env.PORT, 10);
  }
  return 3000;
}

const PORT = resolvePort();

// Initialize SQLite database
initDatabase();

// Ensure database has initial or upgraded 10-year historical seed
try {
  seedData();
  ensureDecember2026ExactSnapshot();
  ensureExternalInvoices2026109And110();
  ensureExternalInvoice2026111();
  ensureCleanBillingAddresses();
  ensureBillingCleanup();
} catch (e) {
  console.error('[VP Expertise] Error checking/seeding DB:', e);
}

app.use(cors());
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// Serve uploaded files securely
const uploadsDir = process.env.UPLOADS_DIR || path.resolve(process.cwd(), 'data/uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}
app.use('/uploads', express.static(uploadsDir));
app.use('/uploads', (_req, res) => {
  res.status(404).json({ error: 'Fichier introuvable sur le cache serveur local.' });
});

// API routes
app.use('/api', apiRouter);

// Health check endpoint
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    version: '1.0.0',
    app: "VP EXPERTISE",
    database: 'connected',
    time: new Date().toISOString(),
  });
});

async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    const clientDist = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(clientDist)) {
      app.use(express.static(clientDist));
      app.get('*', (_req, res) => {
        res.sendFile(path.resolve(clientDist, 'index.html'));
      });
    }
  } else {
    process.env.DISABLE_HMR = 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = app.listen(Number(PORT), '0.0.0.0', () => {
    console.log(`[VP Expertise] App running at http://0.0.0.0:${PORT}`);
  });

  server.on('error', (err: any) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[VP Expertise] Port ${PORT} is already in use.`);
      process.exit(1);
    } else {
      console.error('[VP Expertise] Server error:', err);
      process.exit(1);
    }
  });

  const gracefulShutdown = () => {
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => {
      process.exit(0);
    }, 2000).unref();
  };

  process.on('SIGTERM', gracefulShutdown);
  process.on('SIGINT', gracefulShutdown);
}

startServer();
