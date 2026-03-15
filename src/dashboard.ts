import express, { Request, Response, NextFunction } from 'express';
import { EventEmitter } from 'events';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from './config.js';
import { db } from './db.js';
import { snipeEngine } from './engine.js';
import { alertManager } from './alerts.js';
import { testMode } from './testmode.js';
import { ScoredTarget, SnipeResult, MissedSnipe, DryRunResult } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Global SSE event bus
export const sseEvents = new EventEmitter();
sseEvents.setMaxListeners(50);

export function createDashboard(): { start: () => void } {
  const app = express();
  app.use(express.json());

  // ── Auth middleware ────────────────────────────────────────────────────────────
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!config.dashboard.token) return next(); // no token = open
    const token = req.query.token ?? req.headers['x-dashboard-token'];
    if (token === config.dashboard.token) return next();
    // Allow SSE with token in query
    res.status(401).json({ error: 'Unauthorized. Pass ?token=<DASHBOARD_TOKEN>' });
  });

  // ── REST API ──────────────────────────────────────────────────────────────────

  app.get('/api/stats', (_req, res) => {
    const snipeStats = db.getSnipeStats();
    const relayStats = db.getRelayStats();
    const digest = alertManager.buildDigest();
    const collections = snipeEngine.getCollections();
    const alertSettings = alertManager.getSettings();

    res.json({
      snipeStats,
      relayStats,
      digest,
      collectionCount: collections.length,
      testMode: testMode.isEnabled,
      relayStrategy: config.relay.strategy,
      alertSettings,
    });
  });

  app.get('/api/history', (req, res) => {
    const limit = Math.min(parseInt(String(req.query.limit ?? '50')), 200);
    const rows = db.getRecentHistory(limit);
    res.json(rows);
  });

  app.get('/api/collections', (_req, res) => {
    res.json(snipeEngine.getCollections());
  });

  app.get('/api/missed', (_req, res) => {
    res.json(alertManager.getMissedSnipes(20));
  });

  app.get('/api/relay-stats', (_req, res) => {
    res.json(db.getRelayStats());
  });

  app.get('/api/paper-stats', (_req, res) => {
    res.json(testMode.getPaperStats());
  });

  // ── SSE live feed ─────────────────────────────────────────────────────────────

  app.get('/api/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.flushHeaders();

    const send = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // Send initial heartbeat
    send('connected', { timestamp: Date.now() });

    // Heartbeat every 25s to keep connection alive
    const heartbeat = setInterval(() => send('ping', { ts: Date.now() }), 25_000);

    // Wire engine events to this SSE connection
    const onTarget = (scored: ScoredTarget) => send('target', {
      priority: scored.priority,
      discountPct: scored.discountPct,
      collection: scored.listing.collectionName,
      tokenId: scored.listing.tokenId,
      priceEth: scored.listing.priceEth,
      permalink: scored.listing.permalink,
      imageUrl: scored.listing.imageUrl,
      timestamp: Date.now(),
    });

    const onSnipeResult = (result: SnipeResult) => send('snipe', {
      success: result.success,
      collection: result.listing.collectionName,
      tokenId: result.listing.tokenId,
      priceEth: result.listing.priceEth,
      txHash: result.txHash,
      relay: (result as any).relay,
      latencyMs: (result as any).latencyMs,
      error: result.error,
      timestamp: Date.now(),
    });

    const onMissed = (missed: MissedSnipe) => send('missed', {
      collection: missed.listing.collectionName,
      tokenId: missed.listing.tokenId,
      priceEth: missed.listing.priceEth,
      reason: missed.reason,
      timestamp: Date.now(),
    });

    const onDryRun = (result: DryRunResult) => send('dryrun', {
      success: result.wouldHaveSucceeded,
      collection: result.listing.collectionName,
      tokenId: result.listing.tokenId,
      priceEth: result.listing.priceEth,
      gasUsed: result.simulatedGasUsed?.toString(),
      timestamp: Date.now(),
    });

    snipeEngine.on('scoredTarget', onTarget);
    snipeEngine.on('snipeResult', onSnipeResult);
    snipeEngine.on('missedSnipe', onMissed);
    snipeEngine.on('dryRun', onDryRun);

    req.on('close', () => {
      clearInterval(heartbeat);
      snipeEngine.off('scoredTarget', onTarget);
      snipeEngine.off('snipeResult', onSnipeResult);
      snipeEngine.off('missedSnipe', onMissed);
      snipeEngine.off('dryRun', onDryRun);
    });
  });

  // ── Serve dashboard HTML ──────────────────────────────────────────────────────
  app.get('/', (_req, res) => {
    res.sendFile(path.join(__dirname, 'dashboard.html'));
  });

  return {
    start() {
      app.listen(config.dashboard.port, () => {
        console.log(`[Dashboard] 🖥️  http://localhost:${config.dashboard.port}${config.dashboard.token ? `?token=${config.dashboard.token}` : ''}`);
      });
    },
  };
}
