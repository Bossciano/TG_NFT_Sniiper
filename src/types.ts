// ─── Core Types ──────────────────────────────────────────────────────────────

export interface WatchedCollection {
  slug: string;
  name: string;
  maxPriceEth: number;
  minRarityRank?: number;
  traits?: TraitFilter[];
  traitLogic?: 'AND' | 'OR';        // AND = all traits must match, OR = any trait matches
  maxFloorMultiple?: number;         // e.g. 0.9 = only snipe if price ≤ 90% of floor
  floorDiscountPct?: number;         // e.g. 10 = only snipe if price is ≥10% below floor
  addedAt: number;
  addedBy: number;
}

export interface TraitFilter {
  traitType: string;
  value: string;
}

export interface SnipeTarget {
  collection: WatchedCollection;
  listing: NFTListing;
  reason: string;
}

export interface NFTListing {
  tokenId: string;
  contractAddress: string;
  collectionSlug: string;
  collectionName: string;
  priceEth: number;
  priceWei: bigint;
  seller: string;
  orderHash: string;
  orderData: OpenSeaOrder;
  imageUrl?: string;
  name?: string;
  permalink: string;
  listedAt: number;
  rarityRank?: number;
  traits?: Trait[];
}

export interface Trait {
  traitType: string;
  value: string;
}

export interface OpenSeaOrder {
  protocol_address: string;
  order_hash: string;
  current_price: string;
  maker: { address: string };
  taker?: { address: string };
  side: string;
  order_type: string;
  cancelled: boolean;
  finalized: boolean;
  protocol_data: {
    parameters: SeaportParameters;
    signature: string;
  };
}

export interface SeaportParameters {
  offerer: string;
  offer: OfferItem[];
  consideration: ConsiderationItem[];
  startTime: string;
  endTime: string;
  orderType: number;
  zone: string;
  zoneHash: string;
  salt: string;
  conduitKey: string;
  totalOriginalConsiderationItems: number;
  counter: string;
}

export interface OfferItem {
  itemType: number;
  token: string;
  identifierOrCriteria: string;
  startAmount: string;
  endAmount: string;
}

export interface ConsiderationItem extends OfferItem {
  recipient: string;
}

export interface BotState {
  watchedCollections: Map<string, WatchedCollection>;
  pendingSnipes: Map<string, SnipeTarget>;
  executedSnipes: SnipeResult[];
  isRunning: boolean;
}

export interface SnipeResult {
  success: boolean;
  listing: NFTListing;
  txHash?: string;
  error?: string;
  timestamp: number;
  gasPaidEth?: number;
}

export interface FloorData {
  floorPriceEth: number;
  currency: string;
  updatedAt: number;
}

export type CommandContext = {
  userId: number;
  username?: string;
  chatId: number;
};

// ─── MEV / Relay Types ────────────────────────────────────────────────────────

export type RelayName = 'flashbots' | 'mevblocker' | 'public';

export interface RelayResult {
  relay: RelayName;
  success: boolean;
  txHash?: string;
  bundleHash?: string;
  blockNumber?: number;
  latencyMs: number;
  error?: string;
}

export interface PreparedTransaction {
  to: string;
  data: string;
  value: bigint;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  nonce: number;
  chainId: number;
  type: number;
}

export interface BundleSimResult {
  success: boolean;
  gasUsed?: bigint;
  error?: string;
}

export interface SpeedSnipeResult extends SnipeResult {
  relay: RelayName;
  allRelayResults?: RelayResult[];
  latencyMs: number;
}

// ─── Test Mode / Dry Run ──────────────────────────────────────────────────────

export interface DryRunResult {
  listing: NFTListing;
  simulationSuccess: boolean;
  simulatedGasUsed?: bigint;
  estimatedGasCostEth?: number;
  wouldHaveSucceeded: boolean;
  rejectionReason?: string;   // why it would have been skipped
  timestamp: number;
  relay: RelayName;
}

export interface PaperTradeStats {
  totalOpportunities: number;
  wouldHaveSucceeded: number;
  wouldHaveFailed: number;
  totalVirtualEthSpent: number;
  avgSimGasUsed: number;
  bestOpportunity?: {
    collectionName: string;
    tokenId: string;
    priceEth: number;
    timestamp: number;
  };
}

// ─── Advanced Alerts ──────────────────────────────────────────────────────────

export type AlertPriority = 'hot' | 'good' | 'standard';

export interface ScoredTarget extends SnipeTarget {
  priority: AlertPriority;
  discountPct: number;        // how far below maxPrice (0–100)
  discountEth: number;        // ETH saved vs max price
  score: number;              // composite score for sorting
}

export interface MissedSnipe {
  listing: NFTListing;
  reason: 'outbid' | 'too_slow' | 'cancelled' | 'expired';
  soldAt?: number;            // timestamp when it sold
  detectedAt: number;
}

export interface DigestData {
  periodHours: number;
  opportunities: number;
  hotAlerts: number;
  snipeAttempts: number;
  snipeSuccesses: number;
  missedSnipes: number;
  ethSpent: number;
  topOpportunity?: {
    collectionName: string;
    tokenId: string;
    priceEth: number;
    discountPct: number;
  };
}

export interface AlertSettings {
  soundEnabled: boolean;          // Telegram notification sound on/off
  hotThresholdPct: number;        // discount % to qualify as "hot" (default 20)
  goodThresholdPct: number;       // discount % to qualify as "good" (default 10)
  cooldownMs: number;             // min ms between alerts per collection (default 30s)
  missedSnipeTracking: boolean;   // watch pending txs for missed snipes
  digestHour: number;             // 0–23 UTC hour to send daily digest
}
