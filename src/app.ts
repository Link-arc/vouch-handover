import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { GeminiHandoverClient } from './gemini.js';
import { generateHandoverReport, HandoverGenerationError } from './handover.js';
import { logStructured } from './logger.js';
import type { HandoverModelClient, HandoverResponse } from './types.js';
import { validateHandoverRequest } from './validation.js';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(CURRENT_DIR, '..');
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 64;

export interface CreateAppOptions {
  modelClient?: HandoverModelClient;
  publicDir?: string;
  dataDir?: string;
  enableCache?: boolean;
}

export function createApp(options: CreateAppOptions = {}): express.Express {
  const app = express();
  const modelClient = options.modelClient ?? new GeminiHandoverClient();
  const publicDir = options.publicDir ?? path.join(PROJECT_ROOT, 'public');
  const dataDir = options.dataDir ?? path.join(PROJECT_ROOT, 'data');
  const enableCache = options.enableCache ?? !options.modelClient;
  const responseCache = new Map<string, { expiresAt: number; data: HandoverResponse }>();

  app.disable('x-powered-by');

  // Basic API & Web security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    );
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  // Malformed JSON error handler
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400) {
      logStructured({
        level: 'warn',
        event: 'request_malformed_json',
        hotel: 'unknown',
        morningDate: 'unknown',
        reason: 'malformed_json_body',
        details: { path: req.path },
      });
      res.status(400).json({
        error: 'Bad Request',
        message: 'Malformed JSON request body.',
      });
      return;
    }
    next(err);
  });

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  // Convenience endpoint for the browser UI to preload sample hotel data.
  // POST /handover remains completely data-driven and hotel-agnostic.
  app.get('/api/sample', async (_req, res) => {
    try {
      const [eventsRaw, proseText] = await Promise.all([
        fs.readFile(path.join(dataDir, 'events.json'), 'utf8'),
        fs.readFile(path.join(dataDir, 'night-logs.md'), 'utf8'),
      ]);
      const parsed = JSON.parse(eventsRaw) as {
        hotel: { id: string; name: string; timezone: string; rooms?: number };
        events: unknown[];
      };
      res.json({
        hotel: parsed.hotel,
        events: parsed.events,
        proseText,
      });
    } catch (err) {
      logStructured({
        level: 'error',
        event: 'sample_data_load_failed',
        reason: 'sample_data_unavailable',
        details: { error: err instanceof Error ? err.message : String(err) },
      });
      res.status(500).json({
        error: 'Internal Server Error',
        message: 'Could not load sample data.',
      });
    }
  });

  app.post('/handover', async (req, res) => {
    const body = req.body as Record<string, unknown> | undefined;
    const rawHotelId =
      body && typeof body.hotel === 'object' && body.hotel !== null
        ? String((body.hotel as Record<string, unknown>).id ?? 'unknown')
        : 'unknown';
    const rawMorningDate =
      body && typeof body.morningDate === 'string' ? body.morningDate : 'unknown';

    const validation = validateHandoverRequest(req.body);
    if (!validation.ok) {
      logStructured({
        level: 'warn',
        event: 'handover_validation_failed',
        hotel: rawHotelId,
        morningDate: rawMorningDate,
        reason: 'invalid_request_payload',
        details: { issues: validation.issues },
      });
      res.status(400).json({
        error: 'Bad Request',
        message: validation.message,
        issues: validation.issues,
      });
      return;
    }

    try {
      const cacheKey = enableCache
        ? crypto.createHash('sha256').update(JSON.stringify(validation.data)).digest('hex')
        : null;

      if (cacheKey) {
        const cached = responseCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          logStructured({
            level: 'info',
            event: 'handover_cache_hit',
            hotel: `${validation.data.hotel.id} (${validation.data.hotel.name})`,
            morningDate: validation.data.morningDate,
            reason: 'served_from_memory_cache',
          });
          res.status(200).json(cached.data);
          return;
        }
      }

      const handover = await generateHandoverReport(validation.data, modelClient);

      if (cacheKey) {
        if (responseCache.size >= MAX_CACHE_ENTRIES) {
          const oldestKey = responseCache.keys().next().value;
          if (oldestKey) responseCache.delete(oldestKey);
        }
        responseCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, data: handover });
      }

      res.status(200).json(handover);
    } catch (err) {
      if (err instanceof HandoverGenerationError) {
        res.status(err.statusCode).json({
          error: 'Handover Generation Failed',
          message: err.message,
        });
        return;
      }

      logStructured({
        level: 'error',
        event: 'handover_unexpected_error',
        hotel: validation.data.hotel.id,
        morningDate: validation.data.morningDate,
        reason: 'unexpected_server_error',
        details: { error: err instanceof Error ? err.message : String(err) },
      });

      res.status(500).json({
        error: 'Internal Server Error',
        message: 'An unexpected error occurred while generating the handover.',
      });
    }
  });

  app.use(express.static(publicDir));

  // Fallback error handler (never leak stack traces)
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    logStructured({
      level: 'error',
      event: 'unhandled_express_error',
      reason: 'unhandled_middleware_error',
      details: {
        path: req.path,
        error: err instanceof Error ? err.message : String(err),
      },
    });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'An unexpected server error occurred.',
    });
  });

  return app;
}

export default createApp();
