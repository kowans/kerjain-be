import cors from 'cors';
import express, { NextFunction, Request, Response } from 'express';
import { config } from './config';
import { ApiError, fromPg } from './lib/errors';
import { requireAuth } from './middleware/auth';
import { authRouter } from './routes/auth';
import { boardsRouter } from './routes/boards';
import { adminRouter } from './routes/admin';
import { helpRouter } from './routes/help';
import { guestRouter, publicGuestRouter } from './routes/guest';
import { insightRouter } from './routes/insight';
import { orgsRouter } from './routes/orgs';
import { peopleRouter } from './routes/people';
import { tasksRouter } from './routes/tasks';

const app = express();
app.use(cors({ origin: config.corsOrigin }));
app.use(express.json({ limit: '100kb' }));

app.get('/api/health', (_req, res) => { res.json({ ok: true }); });
app.use('/api/auth', authRouter);
// Halaman tamu: satu-satunya route data tanpa login (token link tamu)
app.use('/api', publicGuestRouter);
// Semua route di bawah ini wajib login
app.use('/api', requireAuth, orgsRouter, boardsRouter, tasksRouter, peopleRouter, adminRouter, helpRouter, insightRouter, guestRouter);

app.use('/api', (_req, _res, next) => next(new ApiError('NOT_FOUND')));

// Error handler: semua error keluar dengan format { error: { code, message, details? } }
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((e: unknown, _req: Request, res: Response, _next: NextFunction) => {
  let err = e instanceof ApiError ? e : fromPg(e);
  if (!err && (e as any)?.type === 'entity.parse.failed') err = new ApiError('VALIDATION_FAILED', 'Body bukan JSON yang valid.');
  if (!err) { console.error(e); err = new ApiError('INTERNAL'); }
  res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });
});

app.listen(config.port, () => {
  console.log(`kerjain-be jalan di http://localhost:${config.port}/api (DEMO_MODE=${config.demoMode})`);
});
