import { config } from './config.js';
import { openSeaClient } from './opensea.js';
import { executor } from './executor.js';
import { listingCache, streamListener } from './stream.js';
import { db } from './db.js';
import { testMode } from './testmode.js';
import { alertManager } from './alerts.js';
import { filterEngine } from './filters.js';
import {
  DryRunResult,
  NFTListing,
  ScoredTarget,
  SnipeResult,
  SnipeTarget,
  SpeedSnipeResult,
  WatchedCollection,
} from './types.js';
import { EventEmitter } from 'events';

export class SnipeEngine extends EventEmitter {
  private collections: Map<string, WatchedCollection> = new Map();
  private isRunning = false;

  // ── Lifecycle ─────────────────────────────────────────────────────────────────

  async start(): Promise<void> {
    if (this.isRunning) return;

    this.isRunning = true;
    console.log('[Engine] Starting...');

    const saved = db.getAllCollections();
    for (const col of saved) this.collections.set(col.slug, col);
    console.log(`[Engine] Restored ${saved.length} collection(s)`);

    streamListener.on('listing', (listing: NFTListing) => {
      this.handleNewListing(listing).catch(console.error);
    });

    await streamListener.connect();
    for (const slug of this.collections.keys()) streamListener.watchCollection(slug);

    const savedStrategy = db.getSetting('relay_strategy');
    if (savedStrategy) {
      (config.relay as Record<string, unknown>).strategy = savedStrategy;
    }

    // Daily digest scheduler
    this.scheduleDailyDigest();

    console.log('[Engine] 🟢 Running');
  }

  stop(): void {
    this.isRunning = false;
    streamListener.disconnect();
    console.log('[Engine] 🔴 Stopped');
  }

  // ── Collection Management ─────────────────────────────────────────────────────

  async addCollection(slug: string, maxPriceEth: number, addedBy: number): Promise<WatchedCollection | null> {
    const info = await openSeaClient.getCollection(slug);
    if (!info) return null;

    const col: WatchedCollection = {
      slug: info.slug, name: info.name, maxPriceEth,
      addedAt: Date.now(), addedBy,
    };

    db.upsertCollection(col);
    this.collections.set(slug, col);
    streamListener.watchCollection(slug);
    return col;
  }

  removeCollection(slug: string): boolean {
    const had = this.collections.has(slug);
    if (had) {
      db.deleteCollection(slug);
      this.collections.delete(slug);
      streamListener.unwatchCollection(slug);
    }
    return had;
  }

  updateMaxPrice(slug: string, maxPriceEth: number): boolean {
    const col = this.collections.get(slug);
    if (!col) return false;
    col.maxPriceEth = maxPriceEth;
    db.upsertCollection(col);
    return true;
  }

  // Full collection update (used by filter commands)
  updateCollection(col: WatchedCollection): void {
    this.collections.set(col.slug, col);
    db.upsertCollection(col);
  }

  getCollections(): WatchedCollection[] { return Array.from(this.collections.values()); }
  getHistory(limit = 10) { return db.getRecentHistory(limit); }
  getStats() { return db.getSnipeStats(); }
  getRelayStats() { return db.getRelayStats(); }

  setRelayStrategy(strategy: string): void {
    (config.relay as Record<string, unknown>).strategy = strategy;
    db.setSetting('relay_strategy', strategy);
  }

  // ── Core Snipe Logic ──────────────────────────────────────────────────────────

  private async handleNewListing(listing: NFTListing): Promise<void> {
    if (listingCache.isDuplicate(listing.orderHash)) return;
    listingCache.mark(listing.orderHash);

    const col = this.collections.get(listing.collectionSlug);
    if (!col) return;

    // Run all filters through the dedicated filter engine
    const filterResult = await filterEngine.evaluate(listing, col, config.sniper.maxSnipeEth);
    if (!filterResult.pass) {
      // Log filter rejection at debug level
      const failedCheck = filterResult.checks.find(c => !c.pass);
      console.debug(
        `[Engine] Filtered: ${listing.collectionName} #${listing.tokenId} — ${failedCheck?.name}: ${failedCheck?.detail}`
      );
      return;
    }

    const baseTarget: SnipeTarget = {
      collection: col,
      listing,
      reason: this.buildReason(listing, col, filterResult.floorPriceEth, filterResult.discountFromFloorPct),
    };

    // Score and prioritize
    const scored: ScoredTarget = alertManager.scoreTarget(baseTarget);

    // Digest accumulation
    alertManager.recordOpportunity(scored);

    // Cooldown check — skip alert but still execute
    const shouldAlert = !alertManager.isOnCooldown(col.slug);
    if (shouldAlert) alertManager.markAlerted(col.slug);

    console.log(
      `[Engine] ${priorityIcon(scored.priority)} ${listing.collectionName} #${listing.tokenId} ` +
      `@ ${listing.priceEth} ETH (${scored.discountPct.toFixed(1)}% below max)`
    );

    // Emit scored target for Telegram
    if (shouldAlert) this.emit('scoredTarget', scored);

    if (config.sniper.notifyOnly) return;

    const result = await executor.executeBuy(listing);

    if (testMode.isEnabled) {
      this.emit('dryRun', result as DryRunResult);
      return;
    }

    const liveResult = result as SpeedSnipeResult;
    db.insertSnipeResult(liveResult);
    db.updateRelayStats(liveResult.relay ?? 'public', liveResult.success, liveResult.latencyMs ?? 0);
    alertManager.recordSnipeAttempt(liveResult.success, liveResult.success ? listing.priceEth : 0);

    // Track missed snipes asynchronously
    if (!liveResult.success) {
      alertManager.checkMissedSnipe(liveResult).then(missed => {
        if (missed) this.emit('missedSnipe', missed);
      });
    }

    this.emit('snipeResult', liveResult);
  }

  private buildReason(listing: NFTListing, col: WatchedCollection, floorPriceEth?: number, discountFromFloorPct?: number): string {
    const parts = [`Price ${listing.priceEth} ETH ≤ max ${col.maxPriceEth} ETH`];
    if (listing.rarityRank) parts.push(`Rarity #${listing.rarityRank}`);
    if (floorPriceEth && discountFromFloorPct !== undefined) {
      parts.push(`${discountFromFloorPct.toFixed(1)}% below floor (${floorPriceEth.toFixed(3)} ETH)`);
    }
    return parts.join(' | ');
  }

  async manualBuy(listing: NFTListing): Promise<SnipeResult> {
    const result = await executor.executeBuy(listing);
    db.insertSnipeResult(result);
    db.updateRelayStats(result.relay ?? 'public', result.success, result.latencyMs ?? 0);
    this.emit('snipeResult', result);
    return result;
  }

  // ── Daily Digest Scheduler ────────────────────────────────────────────────────

  private scheduleDailyDigest(): void {
    const settings = alertManager.getSettings();
    const now = new Date();

    // Calculate ms until next digest hour (UTC)
    const nextDigest = new Date(now);
    nextDigest.setUTCHours(settings.digestHour, 0, 0, 0);
    if (nextDigest <= now) nextDigest.setUTCDate(nextDigest.getUTCDate() + 1);

    const msUntil = nextDigest.getTime() - now.getTime();

    setTimeout(() => {
      this.emit('digest', alertManager.buildDigest());
      alertManager.resetDigest();
      // Re-schedule next day
      this.scheduleDailyDigest();
    }, msUntil);

    console.log(`[Engine] Daily digest scheduled in ${Math.round(msUntil / 3_600_000)}h`);
  }
}

function priorityIcon(p: string): string {
  if (p === 'hot') return '🔴';
  if (p === 'good') return '🟡';
  return '🟢';
}

export const snipeEngine = new SnipeEngine();
