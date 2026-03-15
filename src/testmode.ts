import { ethers } from 'ethers';
import { config } from './config.js';
import { FlashbotsRelay } from './relays/flashbots.js';
import { db } from './db.js';
import { DryRunResult, NFTListing, PaperTradeStats } from './types.js';

/**
 * TestMode
 *
 * When enabled, instead of broadcasting transactions:
 *   1. Validates all pre-conditions (gas, balance, order expiry)
 *   2. Simulates the tx via Flashbots eth_callBundle — real EVM execution,
 *      no gas spent, tells you exact outcome + gas used
 *   3. Logs result as a "paper trade" to the DB
 *   4. Emits a dry-run alert to Telegram with simulation details
 *
 * This lets you:
 *   - Tune filters without spending ETH
 *   - Verify your wallet/RPC setup is correct
 *   - Measure how many opportunities you'd catch per day
 *   - Spot revert reasons before they cost you gas
 */
export class TestMode {
  private enabled: boolean;
  private provider: ethers.JsonRpcProvider;
  private wallet: ethers.Wallet;
  private flashbots: FlashbotsRelay;

  // In-memory paper trade log for quick /paperstat queries
  private paperTrades: DryRunResult[] = [];

  constructor() {
    // Persist test mode state across restarts
    const saved = db.getSetting('test_mode');
    this.enabled = saved === 'true' || process.env.TEST_MODE === 'true';

    this.provider = new ethers.JsonRpcProvider(config.ethereum.rpcUrl);
    this.wallet = new ethers.Wallet(config.ethereum.privateKey, this.provider);
    this.flashbots = new FlashbotsRelay(this.provider);

    console.log(`[TestMode] ${this.enabled ? '🧪 ENABLED — dry-run mode' : '🔴 Disabled — live mode'}`);
  }

  // ── State ─────────────────────────────────────────────────────────────────────

  get isEnabled(): boolean {
    return this.enabled;
  }

  enable(): void {
    this.enabled = true;
    db.setSetting('test_mode', 'true');
    console.log('[TestMode] 🧪 Enabled');
  }

  disable(): void {
    this.enabled = false;
    db.setSetting('test_mode', 'false');
    console.log('[TestMode] 🔴 Disabled — live mode');
  }

  toggle(): boolean {
    this.enabled ? this.disable() : this.enable();
    return this.enabled;
  }

  // ── Dry Run ───────────────────────────────────────────────────────────────────

  async dryRun(listing: NFTListing, calldata: string): Promise<DryRunResult> {
    const timestamp = Date.now();

    console.log(`[TestMode] 🧪 Dry-run: ${listing.collectionName} #${listing.tokenId} @ ${listing.priceEth} ETH`);

    // ── Pre-condition checks (same as live) ──────────────────────────────────

    const rejectionReason = await this.checkPreconditions(listing);

    if (rejectionReason) {
      const result: DryRunResult = {
        listing,
        simulationSuccess: false,
        wouldHaveSucceeded: false,
        rejectionReason,
        timestamp,
        relay: 'public',
      };
      this.record(result);
      return result;
    }

    // ── EVM Simulation via Flashbots ─────────────────────────────────────────

    let simulationSuccess = false;
    let simulatedGasUsed: bigint | undefined;
    let estimatedGasCostEth: number | undefined;
    let simError: string | undefined;

    try {
      // Build and sign the tx for simulation (no broadcast)
      const feeData = await this.provider.getFeeData();
      const nonce = await this.wallet.getNonce('pending');

      const signedTx = await this.wallet.signTransaction({
        to: config.ethereum.seaportAddress,
        data: calldata,
        value: listing.priceWei,
        gasLimit: 300_000n,
        maxFeePerGas: feeData.maxFeePerGas ?? ethers.parseUnits('50', 'gwei'),
        maxPriorityFeePerGas: ethers.parseUnits(String(config.sniper.priorityFeeGwei), 'gwei'),
        nonce,
        chainId: config.ethereum.chainId,
        type: 2,
      });

      const sim = await this.flashbots.simulate(signedTx);

      simulationSuccess = sim.success;
      simulatedGasUsed = sim.gasUsed;
      simError = sim.error;

      if (sim.gasUsed && feeData.maxFeePerGas) {
        const gasCostWei = sim.gasUsed * feeData.maxFeePerGas;
        estimatedGasCostEth = parseFloat(ethers.formatEther(gasCostWei));
      }

      console.log(
        `[TestMode] Simulation ${sim.success ? '✅' : '❌'} | ` +
        `gas: ${sim.gasUsed?.toString() ?? 'N/A'} | ` +
        `${sim.error ?? 'no errors'}`
      );
    } catch (err) {
      simError = err instanceof Error ? err.message : String(err);
      console.warn(`[TestMode] Simulation threw: ${simError}`);
    }

    const result: DryRunResult = {
      listing,
      simulationSuccess,
      simulatedGasUsed,
      estimatedGasCostEth,
      wouldHaveSucceeded: simulationSuccess,
      rejectionReason: simulationSuccess ? undefined : (simError ?? 'Simulation failed'),
      timestamp,
      relay: config.relay.strategy === 'fastest' ? 'flashbots' : config.relay.strategy as 'flashbots' | 'mevblocker' | 'public',
    };

    this.record(result);
    return result;
  }

  // ── Paper Trade Stats ─────────────────────────────────────────────────────────

  getPaperStats(): PaperTradeStats {
    const trades = this.paperTrades;
    const succeeded = trades.filter(t => t.wouldHaveSucceeded);
    const totalEth = succeeded.reduce((sum, t) => sum + t.listing.priceEth, 0);
    const gasValues = succeeded
      .filter(t => t.simulatedGasUsed)
      .map(t => Number(t.simulatedGasUsed!));
    const avgGas = gasValues.length
      ? gasValues.reduce((a, b) => a + b, 0) / gasValues.length
      : 0;

    const best = succeeded.sort((a, b) => a.listing.priceEth - b.listing.priceEth)[0];

    return {
      totalOpportunities: trades.length,
      wouldHaveSucceeded: succeeded.length,
      wouldHaveFailed: trades.length - succeeded.length,
      totalVirtualEthSpent: totalEth,
      avgSimGasUsed: avgGas,
      bestOpportunity: best
        ? {
            collectionName: best.listing.collectionName,
            tokenId: best.listing.tokenId,
            priceEth: best.listing.priceEth,
            timestamp: best.timestamp,
          }
        : undefined,
    };
  }

  getRecentPaperTrades(limit = 10): DryRunResult[] {
    return this.paperTrades.slice(-limit).reverse();
  }

  clearPaperTrades(): void {
    this.paperTrades = [];
  }

  // ── Private ───────────────────────────────────────────────────────────────────

  private async checkPreconditions(listing: NFTListing): Promise<string | null> {
    // No order data
    if (!listing.orderData) return 'No order data from OpenSea';

    // Order expired
    const endTime = parseInt(listing.orderData.protocol_data.parameters.endTime, 10);
    if (endTime < Math.floor(Date.now() / 1000)) return 'Order already expired';

    // Order cancelled
    if (listing.orderData.cancelled) return 'Order was cancelled';

    // Gas check
    const feeData = await this.provider.getFeeData();
    const current = feeData.maxFeePerGas ?? 0n;
    const maxAllowed = ethers.parseUnits(String(config.sniper.maxGasGwei), 'gwei');
    if (current > maxAllowed) {
      const currentGwei = parseFloat(ethers.formatUnits(current, 'gwei')).toFixed(1);
      return `Gas too high: ${currentGwei} gwei (max ${config.sniper.maxGasGwei})`;
    }

    // Balance check (virtual — still useful to know)
    const balance = await this.provider.getBalance(this.wallet.address);
    if (balance < listing.priceWei) {
      return `Insufficient balance: have ${parseFloat(ethers.formatEther(balance)).toFixed(4)} ETH, need ${listing.priceEth} ETH`;
    }

    return null; // all good
  }

  private record(result: DryRunResult): void {
    this.paperTrades.push(result);
    // Keep last 1000 in memory
    if (this.paperTrades.length > 1000) {
      this.paperTrades = this.paperTrades.slice(-1000);
    }

    // Also persist to DB as a failed snipe with test flag
    // We reuse snipe_history with a special relay tag 'dry_run'
    db.insertSnipeResult({
      success: result.wouldHaveSucceeded,
      listing: result.listing,
      txHash: undefined,
      error: result.rejectionReason ?? (result.simulationSuccess ? undefined : 'Simulation failed'),
      timestamp: result.timestamp,
      gasPaidEth: undefined,
      relay: 'dry_run' as never,
      latencyMs: 0,
      allRelayResults: undefined,
    });
  }
}

export const testMode = new TestMode();
