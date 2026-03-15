import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { WatchedCollection, SnipeResult, SpeedSnipeResult } from './types.js';

// ── Schema version — bump when migrations are added ──────────────────────────
const SCHEMA_VERSION = 2;

// ── DB file location ──────────────────────────────────────────────────────────
const DB_DIR = process.env.DB_DIR ?? './data';
const DB_PATH = path.join(DB_DIR, 'sniper.db');

export class SnipeDB {
  private db: Database.Database;

  constructor(dbPath = DB_PATH) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });

    this.db = new Database(dbPath);

    // WAL mode: faster writes, safe concurrent reads
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('synchronous = NORMAL');

    this.migrate();
    console.log(`[DB] Opened: ${dbPath}`);
  }

  // ── Migrations ────────────────────────────────────────────────────────────────

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_version (
        version INTEGER NOT NULL
      );
    `);

    const row = this.db.prepare('SELECT version FROM schema_version').get() as
      | { version: number }
      | undefined;

    const currentVersion = row?.version ?? 0;

    if (currentVersion < 1) {
      this.db.exec(`
        -- ── Watched Collections ─────────────────────────────────────────────────
        CREATE TABLE IF NOT EXISTS watched_collections (
          slug              TEXT PRIMARY KEY,
          name              TEXT NOT NULL,
          max_price_eth     REAL NOT NULL,
          min_rarity_rank   INTEGER,
          traits_json       TEXT,           -- JSON array of TraitFilter
          added_at          INTEGER NOT NULL,
          added_by          INTEGER NOT NULL
        );

        -- ── Snipe History ────────────────────────────────────────────────────────
        CREATE TABLE IF NOT EXISTS snipe_history (
          id                INTEGER PRIMARY KEY AUTOINCREMENT,
          success           INTEGER NOT NULL,   -- 0 | 1
          tx_hash           TEXT,
          relay             TEXT,
          latency_ms        INTEGER,
          price_eth         REAL NOT NULL,
          gas_paid_eth      REAL,
          error             TEXT,
          collection_slug   TEXT NOT NULL,
          collection_name   TEXT NOT NULL,
          token_id          TEXT NOT NULL,
          contract_address  TEXT NOT NULL,
          permalink         TEXT,
          timestamp         INTEGER NOT NULL
        );

        -- ── Relay Performance Stats ──────────────────────────────────────────────
        CREATE TABLE IF NOT EXISTS relay_stats (
          relay             TEXT PRIMARY KEY,
          wins              INTEGER NOT NULL DEFAULT 0,
          total             INTEGER NOT NULL DEFAULT 0,
          avg_latency_ms    REAL NOT NULL DEFAULT 0
        );

        -- ── Bot Settings (key/value store) ───────────────────────────────────────
        CREATE TABLE IF NOT EXISTS settings (
          key               TEXT PRIMARY KEY,
          value             TEXT NOT NULL,
          updated_at        INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_snipe_history_slug
          ON snipe_history(collection_slug);
        CREATE INDEX IF NOT EXISTS idx_snipe_history_timestamp
          ON snipe_history(timestamp DESC);
        CREATE INDEX IF NOT EXISTS idx_snipe_history_success
          ON snipe_history(success);
      `);

      this.db.prepare(
        currentVersion === 0
          ? 'INSERT INTO schema_version VALUES (?)'
          : 'UPDATE schema_version SET version = ?'
      ).run(SCHEMA_VERSION);

      console.log(`[DB] Migrated to schema v${SCHEMA_VERSION}`);
    }

    if (currentVersion < 2) {
      // Add new filter columns to watched_collections
      this.db.exec(`
        ALTER TABLE watched_collections ADD COLUMN trait_logic TEXT DEFAULT 'AND';
        ALTER TABLE watched_collections ADD COLUMN max_floor_multiple REAL;
        ALTER TABLE watched_collections ADD COLUMN floor_discount_pct REAL;
      `);

      this.db.prepare('UPDATE schema_version SET version = ?').run(2);
      console.log('[DB] Migrated to schema v2 (smart filters)');
    }
  }

  // ── Watched Collections ───────────────────────────────────────────────────────

  upsertCollection(col: WatchedCollection): void {
    this.db.prepare(`
      INSERT INTO watched_collections
        (slug, name, max_price_eth, min_rarity_rank, traits_json, trait_logic,
         max_floor_multiple, floor_discount_pct, added_at, added_by)
      VALUES
        (@slug, @name, @max_price_eth, @min_rarity_rank, @traits_json, @trait_logic,
         @max_floor_multiple, @floor_discount_pct, @added_at, @added_by)
      ON CONFLICT(slug) DO UPDATE SET
        name               = excluded.name,
        max_price_eth      = excluded.max_price_eth,
        min_rarity_rank    = excluded.min_rarity_rank,
        traits_json        = excluded.traits_json,
        trait_logic        = excluded.trait_logic,
        max_floor_multiple = excluded.max_floor_multiple,
        floor_discount_pct = excluded.floor_discount_pct
    `).run({
      slug:               col.slug,
      name:               col.name,
      max_price_eth:      col.maxPriceEth,
      min_rarity_rank:    col.minRarityRank ?? null,
      traits_json:        col.traits ? JSON.stringify(col.traits) : null,
      trait_logic:        col.traitLogic ?? 'AND',
      max_floor_multiple: col.maxFloorMultiple ?? null,
      floor_discount_pct: col.floorDiscountPct ?? null,
      added_at:           col.addedAt,
      added_by:           col.addedBy,
    });
  }

  deleteCollection(slug: string): boolean {
    const result = this.db.prepare(
      'DELETE FROM watched_collections WHERE slug = ?'
    ).run(slug);
    return result.changes > 0;
  }

  getAllCollections(): WatchedCollection[] {
    const rows = this.db.prepare(
      'SELECT * FROM watched_collections ORDER BY added_at ASC'
    ).all() as RawCollection[];

    return rows.map(this.rowToCollection);
  }

  getCollection(slug: string): WatchedCollection | null {
    const row = this.db.prepare(
      'SELECT * FROM watched_collections WHERE slug = ?'
    ).get(slug) as RawCollection | undefined;

    return row ? this.rowToCollection(row) : null;
  }

  updateMaxPrice(slug: string, maxPriceEth: number): boolean {
    const result = this.db.prepare(
      'UPDATE watched_collections SET max_price_eth = ? WHERE slug = ?'
    ).run(maxPriceEth, slug);
    return result.changes > 0;
  }

  // ── Snipe History ─────────────────────────────────────────────────────────────

  insertSnipeResult(result: SnipeResult | SpeedSnipeResult): void {
    const speed = result as SpeedSnipeResult;
    this.db.prepare(`
      INSERT INTO snipe_history (
        success, tx_hash, relay, latency_ms, price_eth, gas_paid_eth,
        error, collection_slug, collection_name, token_id,
        contract_address, permalink, timestamp
      ) VALUES (
        @success, @tx_hash, @relay, @latency_ms, @price_eth, @gas_paid_eth,
        @error, @collection_slug, @collection_name, @token_id,
        @contract_address, @permalink, @timestamp
      )
    `).run({
      success:          result.success ? 1 : 0,
      tx_hash:          result.txHash ?? null,
      relay:            speed.relay ?? null,
      latency_ms:       speed.latencyMs ?? null,
      price_eth:        result.listing.priceEth,
      gas_paid_eth:     result.gasPaidEth ?? null,
      error:            result.error ?? null,
      collection_slug:  result.listing.collectionSlug,
      collection_name:  result.listing.collectionName,
      token_id:         result.listing.tokenId,
      contract_address: result.listing.contractAddress,
      permalink:        result.listing.permalink ?? null,
      timestamp:        result.timestamp,
    });
  }

  getRecentHistory(limit = 20): SnipeHistoryRow[] {
    return this.db.prepare(`
      SELECT * FROM snipe_history
      ORDER BY timestamp DESC
      LIMIT ?
    `).all(limit) as SnipeHistoryRow[];
  }

  getHistoryByCollection(slug: string, limit = 20): SnipeHistoryRow[] {
    return this.db.prepare(`
      SELECT * FROM snipe_history
      WHERE collection_slug = ?
      ORDER BY timestamp DESC
      LIMIT ?
    `).all(slug, limit) as SnipeHistoryRow[];
  }

  getSnipeStats(): SnipeStats {
    const row = this.db.prepare(`
      SELECT
        COUNT(*)                          AS total,
        SUM(success)                      AS successes,
        SUM(CASE WHEN success=0 THEN 1 ELSE 0 END) AS failures,
        SUM(price_eth * success)          AS total_eth_spent,
        MIN(CASE WHEN success=1 THEN price_eth END) AS cheapest_snipe,
        MAX(CASE WHEN success=1 THEN price_eth END) AS most_expensive_snipe,
        AVG(CASE WHEN success=1 THEN latency_ms END) AS avg_latency_ms
      FROM snipe_history
    `).get() as RawStats;

    return {
      total:              row.total ?? 0,
      successes:          row.successes ?? 0,
      failures:           row.failures ?? 0,
      totalEthSpent:      row.total_eth_spent ?? 0,
      cheapestSnipe:      row.cheapest_snipe ?? 0,
      mostExpensiveSnipe: row.most_expensive_snipe ?? 0,
      avgLatencyMs:       row.avg_latency_ms ?? 0,
    };
  }

  // ── Relay Stats ───────────────────────────────────────────────────────────────

  updateRelayStats(relay: string, success: boolean, latencyMs: number): void {
    this.db.prepare(`
      INSERT INTO relay_stats (relay, wins, total, avg_latency_ms)
      VALUES (@relay, @win, 1, @latency)
      ON CONFLICT(relay) DO UPDATE SET
        wins          = wins + @win,
        total         = total + 1,
        avg_latency_ms = (avg_latency_ms * total + @latency) / (total + 1)
    `).run({
      relay,
      win:     success ? 1 : 0,
      latency: latencyMs,
    });
  }

  getRelayStats(): RelayStatRow[] {
    return this.db.prepare(
      'SELECT * FROM relay_stats ORDER BY wins DESC'
    ).all() as RelayStatRow[];
  }

  // ── Settings ──────────────────────────────────────────────────────────────────

  getSetting(key: string): string | null {
    const row = this.db.prepare(
      'SELECT value FROM settings WHERE key = ?'
    ).get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare(`
      INSERT INTO settings (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(key, value, Date.now());
  }

  // ── Utilities ─────────────────────────────────────────────────────────────────

  vacuumAndAnalyze(): void {
    this.db.exec('PRAGMA optimize; VACUUM;');
  }

  getDatabaseSize(): string {
    const stats = fs.statSync(DB_PATH);
    const bytes = stats.size;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  }

  close(): void {
    this.db.close();
  }

  // ── Private row mappers ───────────────────────────────────────────────────────

  private rowToCollection(row: RawCollection): WatchedCollection {
    return {
      slug:              row.slug,
      name:              row.name,
      maxPriceEth:       row.max_price_eth,
      minRarityRank:     row.min_rarity_rank ?? undefined,
      traits:            row.traits_json ? JSON.parse(row.traits_json) : undefined,
      traitLogic:        (row.trait_logic as 'AND' | 'OR') ?? 'AND',
      maxFloorMultiple:  row.max_floor_multiple ?? undefined,
      floorDiscountPct:  row.floor_discount_pct ?? undefined,
      addedAt:           row.added_at,
      addedBy:           row.added_by,
    };
  }
}

// ── Row types (internal) ──────────────────────────────────────────────────────

interface RawCollection {
  slug:               string;
  name:               string;
  max_price_eth:      number;
  min_rarity_rank:    number | null;
  traits_json:        string | null;
  trait_logic:        string | null;
  max_floor_multiple: number | null;
  floor_discount_pct: number | null;
  added_at:           number;
  added_by:           number;
}

interface RawStats {
  total:               number;
  successes:           number;
  failures:            number;
  total_eth_spent:     number;
  cheapest_snipe:      number;
  most_expensive_snipe:number;
  avg_latency_ms:      number;
}

export interface SnipeHistoryRow {
  id:               number;
  success:          number;
  tx_hash:          string | null;
  relay:            string | null;
  latency_ms:       number | null;
  price_eth:        number;
  gas_paid_eth:     number | null;
  error:            string | null;
  collection_slug:  string;
  collection_name:  string;
  token_id:         string;
  contract_address: string;
  permalink:        string | null;
  timestamp:        number;
}

export interface RelayStatRow {
  relay:          string;
  wins:           number;
  total:          number;
  avg_latency_ms: number;
}

export interface SnipeStats {
  total:              number;
  successes:          number;
  failures:           number;
  totalEthSpent:      number;
  cheapestSnipe:      number;
  mostExpensiveSnipe: number;
  avgLatencyMs:       number;
}

// ── Singleton ─────────────────────────────────────────────────────────────────
export const db = new SnipeDB();
