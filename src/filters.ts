import { openSeaClient } from './opensea.js';
import { FloorData, NFTListing, WatchedCollection } from './types.js';

/**
 * FilterEngine
 *
 * Evaluates whether a listing passes all active filters for a collection.
 * Returns a detailed FilterResult explaining exactly why it passed or failed,
 * which powers both the snipe decision and the /filtertest preview command.
 *
 * Filters (all optional, stacked with AND logic between groups):
 *   1. Max price             — listing.priceEth ≤ collection.maxPriceEth
 *   2. Global price cap      — listing.priceEth ≤ config.maxSnipeEth
 *   3. Floor discount        — listing price ≥ X% below current floor
 *   4. Floor multiple        — listing price ≤ X × current floor
 *   5. Rarity rank           — listing.rarityRank ≤ collection.minRarityRank
 *   6. Traits                — AND: all filters match / OR: any filter matches
 */

export interface FilterResult {
  pass: boolean;
  checks: FilterCheck[];
  floorPriceEth?: number;        // cached floor used in evaluation
  discountFromFloorPct?: number; // how far below floor this listing is
}

export interface FilterCheck {
  name: string;
  pass: boolean;
  detail: string;
}

// Floor cache: slug → { floor, fetchedAt }
const floorCache = new Map<string, { floor: FloorData; fetchedAt: number }>();
const FLOOR_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

export class FilterEngine {

  async evaluate(
    listing: NFTListing,
    col: WatchedCollection,
    globalMaxEth: number
  ): Promise<FilterResult> {
    const checks: FilterCheck[] = [];

    // ── 1. Max price ───────────────────────────────────────────────────────────
    const priceCheck = listing.priceEth <= col.maxPriceEth;
    checks.push({
      name: 'Max price',
      pass: priceCheck,
      detail: `${listing.priceEth.toFixed(4)} ETH ${priceCheck ? '≤' : '>'} max ${col.maxPriceEth} ETH`,
    });
    if (!priceCheck) return { pass: false, checks };

    // ── 2. Global cap ──────────────────────────────────────────────────────────
    const globalCheck = listing.priceEth <= globalMaxEth;
    checks.push({
      name: 'Global cap',
      pass: globalCheck,
      detail: `${listing.priceEth.toFixed(4)} ETH ${globalCheck ? '≤' : '>'} global cap ${globalMaxEth} ETH`,
    });
    if (!globalCheck) return { pass: false, checks };

    // ── 3 & 4. Floor-based filters ─────────────────────────────────────────────
    let floorPriceEth: number | undefined;
    let discountFromFloorPct: number | undefined;

    if (col.floorDiscountPct !== undefined || col.maxFloorMultiple !== undefined) {
      const floor = await this.fetchFloor(col.slug);
      if (floor) {
        floorPriceEth = floor.floorPriceEth;
        discountFromFloorPct = floorPriceEth > 0
          ? ((floorPriceEth - listing.priceEth) / floorPriceEth) * 100
          : 0;

        // Floor discount — must be at least X% below floor
        if (col.floorDiscountPct !== undefined) {
          const discountPass = discountFromFloorPct >= col.floorDiscountPct;
          checks.push({
            name: 'Floor discount',
            pass: discountPass,
            detail: `${discountFromFloorPct.toFixed(1)}% below floor ${discountPass ? '≥' : '<'} required ${col.floorDiscountPct}%`,
          });
          if (!discountPass) return { pass: false, checks, floorPriceEth, discountFromFloorPct };
        }

        // Floor multiple — price must be ≤ N × floor
        if (col.maxFloorMultiple !== undefined) {
          const ceiling = floor.floorPriceEth * col.maxFloorMultiple;
          const multiplePass = listing.priceEth <= ceiling;
          checks.push({
            name: 'Floor multiple',
            pass: multiplePass,
            detail: `${listing.priceEth.toFixed(4)} ETH ${multiplePass ? '≤' : '>'} ${col.maxFloorMultiple}× floor (${ceiling.toFixed(4)} ETH)`,
          });
          if (!multiplePass) return { pass: false, checks, floorPriceEth, discountFromFloorPct };
        }
      } else {
        // Floor unavailable — skip floor filters but warn
        checks.push({
          name: 'Floor price',
          pass: true,
          detail: 'Floor unavailable — skipping floor filters',
        });
      }
    }

    // ── 5. Rarity rank ─────────────────────────────────────────────────────────
    if (col.minRarityRank !== undefined) {
      const hasRarity = listing.rarityRank !== undefined;
      const rarityPass = hasRarity && listing.rarityRank! <= col.minRarityRank;
      checks.push({
        name: 'Rarity rank',
        pass: rarityPass,
        detail: hasRarity
          ? `rank #${listing.rarityRank} ${rarityPass ? '≤' : '>'} max rank #${col.minRarityRank}`
          : 'No rarity data for this token',
      });
      if (!rarityPass) return { pass: false, checks, floorPriceEth, discountFromFloorPct };
    }

    // ── 6. Trait filters ───────────────────────────────────────────────────────
    if (col.traits && col.traits.length > 0) {
      const logic = col.traitLogic ?? 'AND';
      const tokenTraits = listing.traits ?? [];

      const traitMatches = col.traits.map(f => {
        const hit = tokenTraits.some(
          t => t.traitType.toLowerCase() === f.traitType.toLowerCase() &&
               t.value.toLowerCase() === f.value.toLowerCase()
        );
        return { filter: f, hit };
      });

      const traitPass = logic === 'AND'
        ? traitMatches.every(m => m.hit)
        : traitMatches.some(m => m.hit);

      const matchedCount = traitMatches.filter(m => m.hit).length;
      checks.push({
        name: `Traits (${logic})`,
        pass: traitPass,
        detail: `${matchedCount}/${col.traits.length} trait(s) matched — ${
          traitMatches.map(m => `${m.filter.traitType}:${m.filter.value}=${m.hit ? '✓' : '✗'}`).join(', ')
        }`,
      });
      if (!traitPass) return { pass: false, checks, floorPriceEth, discountFromFloorPct };
    }

    return { pass: true, checks, floorPriceEth, discountFromFloorPct };
  }

  // ── Floor cache ───────────────────────────────────────────────────────────────

  async fetchFloor(slug: string): Promise<FloorData | null> {
    const cached = floorCache.get(slug);
    if (cached && Date.now() - cached.fetchedAt < FLOOR_CACHE_TTL) {
      return cached.floor;
    }

    const floor = await openSeaClient.getFloorPrice(slug);
    if (floor) {
      floorCache.set(slug, { floor, fetchedAt: Date.now() });
    }
    return floor;
  }

  invalidateFloorCache(slug: string): void {
    floorCache.delete(slug);
  }

  // ── Filter summary for /filters command ──────────────────────────────────────

  summarize(col: WatchedCollection): string[] {
    const lines: string[] = [];

    lines.push(`💰 Max price: ${col.maxPriceEth} ETH`);

    if (col.floorDiscountPct !== undefined) {
      lines.push(`📉 Floor discount: ≥${col.floorDiscountPct}% below floor`);
    }
    if (col.maxFloorMultiple !== undefined) {
      lines.push(`✖️ Floor multiple: ≤${col.maxFloorMultiple}× floor`);
    }
    if (col.minRarityRank !== undefined) {
      lines.push(`✨ Rarity: top #${col.minRarityRank}`);
    }
    if (col.traits && col.traits.length > 0) {
      const logic = col.traitLogic ?? 'AND';
      lines.push(`🎨 Traits (${logic}):`);
      col.traits.forEach(t => lines.push(`   • ${t.traitType}: ${t.value}`));
    }

    return lines;
  }
}

export const filterEngine = new FilterEngine();
