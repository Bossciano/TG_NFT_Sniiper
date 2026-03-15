import { ethers } from 'ethers';
import { db } from './db.js';
import { config } from './config.js';
import {
  AlertPriority,
  AlertSettings,
  DigestData,
  MissedSnipe,
  NFTListing,
  ScoredTarget,
  SnipeTarget,
  SpeedSnipeResult,
} from './types.js';

const DEFAULT_SETTINGS: AlertSettings = {
  soundEnabled: true,
  hotThresholdPct: 20,    // ≥20% below your max → 🔴 Hot
  goodThresholdPct: 10,   // ≥10% below your max → 🟡 Good
  cooldownMs: 30_000,     // max one alert per collection per 30s
  missedSnipeTracking: true,
  digestHour: 9,          // 9 AM UTC daily digest
};

export class AlertManager {
  private settings: AlertSettings;
  private provider: ethers.JsonRpcProvider;

  // Cooldown tracker: slug → last alert timestamp
  private cooldowns: Map<string, number> = new Map();

  // Missed snipe tracker: orderHash → { listing, submittedAt }
  private pendingTxs: Map<string, { listing: NFTListing; submittedAt: number }> = new Map();

  // In-memory digest accumulator (resets at digest send time)
  private digestAccumulator: {
    opportunities: number;
    hotAlerts: number;
    attempts: number;
    successes: number;
    missed: number;
    ethSpent: number;
    topOpportunity?: ScoredTarget;
    windowStart: number;
  } = this.freshAccumulator();

  // Missed snipe log
  private missedSnipes: MissedSnipe[] = [];

  constructor() {
    this.provider = new ethers.JsonRpcProvider(config.ethereum.rpcUrl);
    this.settings = this.loadSettings();
    console.log('[Alerts] Alert manager initialized');
  }

  // ── Priority Scoring ──────────────────────────────────────────────────────────

  scoreTarget(target: SnipeTarget): ScoredTarget {
    const { listing, collection } = target;
    const maxPrice = collection.maxPriceEth;

    // Discount as % of max price
    const discountEth = maxPrice - listing.priceEth;
    const discountPct = (discountEth / maxPrice) * 100;

    // Composite score: heavier weight on discount, bonus for rarity
    let score = discountPct * 2;
    if (listing.rarityRank) {
      // Top 1% of collection = big bonus
      score += Math.max(0, 50 - listing.rarityRank / 100);
    }

    const priority = this.getPriority(discountPct);

    return { ...target, priority, discountPct, discountEth, score };
  }

  private getPriority(discountPct: number): AlertPriority {
    if (discountPct >= this.settings.hotThresholdPct) return 'hot';
    if (discountPct >= this.settings.goodThresholdPct) return 'good';
    return 'standard';
  }

  // ── Cooldown ──────────────────────────────────────────────────────────────────

  isOnCooldown(slug: string): boolean {
    const last = this.cooldowns.get(slug);
    if (!last) return false;
    return Date.now() - last < this.settings.cooldownMs;
  }

  markAlerted(slug: string): void {
    this.cooldowns.set(slug, Date.now());
  }

  // ── Telegram Send Options ─────────────────────────────────────────────────────

  /**
   * Returns Telegram sendMessage extra options based on priority + sound settings.
   * Hot alerts always ring. Good/standard respect the sound setting.
   */
  getTelegramOptions(priority: AlertPriority): {
    disable_notification: boolean;
    protect_content?: boolean;
  } {
    const silent =
      !this.settings.soundEnabled && priority !== 'hot';

    return { disable_notification: silent };
  }

  // ── Missed Snipe Tracking ─────────────────────────────────────────────────────

  trackPendingTx(listing: NFTListing): void {
    if (!this.settings.missedSnipeTracking) return;
    this.pendingTxs.set(listing.orderHash, { listing, submittedAt: Date.now() });
  }

  async checkMissedSnipe(result: SpeedSnipeResult): Promise<MissedSnipe | null> {
    if (!this.settings.missedSnipeTracking) return null;
    if (result.success) return null;

    const listing = result.listing;

    // Poll OpenSea to see if the item sold to someone else
    try {
      const { default: axios } = await import('axios');
      const response = await axios.get(
        `${config.opensea.apiBase}/orders/ethereum/seaport/listings`,
        {
          params: {
            asset_contract_address: listing.contractAddress,
            token_ids: listing.tokenId,
            order_by: 'eth_price',
            order_direction: 'asc',
            limit: 1,
          },
          headers: { 'X-API-KEY': config.opensea.apiKey },
          timeout: 8_000,
        }
      );

      const orders = response.data?.orders ?? [];
      const ourOrder = orders.find((o: { order_hash: string }) =>
        o.order_hash === listing.orderHash
      );

      let reason: MissedSnipe['reason'] = 'too_slow';

      if (!ourOrder) {
        // Order gone — either sold, cancelled, or expired
        const endTime = parseInt(
          listing.orderData?.protocol_data?.parameters?.endTime ?? '0', 10
        );
        if (endTime < Math.floor(Date.now() / 1000)) {
          reason = 'expired';
        } else if (listing.orderData?.cancelled) {
          reason = 'cancelled';
        } else {
          reason = 'outbid'; // most likely sold to someone faster
        }
      } else {
        return null; // order still active, just failed tx
      }

      const missed: MissedSnipe = {
        listing,
        reason,
        detectedAt: Date.now(),
      };

      this.missedSnipes.push(missed);
      if (this.missedSnipes.length > 200) this.missedSnipes = this.missedSnipes.slice(-200);

      this.digestAccumulator.missed++;
      return missed;
    } catch {
      return null;
    }
  }

  getMissedSnipes(limit = 10): MissedSnipe[] {
    return this.missedSnipes.slice(-limit).reverse();
  }

  // ── Digest ────────────────────────────────────────────────────────────────────

  recordOpportunity(scored: ScoredTarget): void {
    this.digestAccumulator.opportunities++;
    if (scored.priority === 'hot') this.digestAccumulator.hotAlerts++;

    if (
      !this.digestAccumulator.topOpportunity ||
      scored.score > this.digestAccumulator.topOpportunity.score
    ) {
      this.digestAccumulator.topOpportunity = scored;
    }
  }

  recordSnipeAttempt(success: boolean, ethSpent: number): void {
    this.digestAccumulator.attempts++;
    if (success) {
      this.digestAccumulator.successes++;
      this.digestAccumulator.ethSpent += ethSpent;
    }
  }

  buildDigest(): DigestData {
    const acc = this.digestAccumulator;
    const periodHours = Math.round((Date.now() - acc.windowStart) / 3_600_000);

    const top = acc.topOpportunity;

    return {
      periodHours: periodHours || 24,
      opportunities: acc.opportunities,
      hotAlerts: acc.hotAlerts,
      snipeAttempts: acc.attempts,
      snipeSuccesses: acc.successes,
      missedSnipes: acc.missed,
      ethSpent: acc.ethSpent,
      topOpportunity: top
        ? {
            collectionName: top.listing.collectionName,
            tokenId: top.listing.tokenId,
            priceEth: top.listing.priceEth,
            discountPct: top.discountPct,
          }
        : undefined,
    };
  }

  resetDigest(): void {
    this.digestAccumulator = this.freshAccumulator();
  }

  // ── Settings Management ───────────────────────────────────────────────────────

  getSettings(): AlertSettings {
    return { ...this.settings };
  }

  updateSettings(partial: Partial<AlertSettings>): void {
    this.settings = { ...this.settings, ...partial };
    db.setSetting('alert_settings', JSON.stringify(this.settings));
    console.log('[Alerts] Settings updated:', partial);
  }

  private loadSettings(): AlertSettings {
    const saved = db.getSetting('alert_settings');
    if (!saved) return { ...DEFAULT_SETTINGS };
    try {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(saved) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  private freshAccumulator() {
    return {
      opportunities: 0,
      hotAlerts: 0,
      attempts: 0,
      successes: 0,
      missed: 0,
      ethSpent: 0,
      topOpportunity: undefined as ScoredTarget | undefined,
      windowStart: Date.now(),
    };
  }
}

export const alertManager = new AlertManager();
