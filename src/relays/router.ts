import { ethers } from 'ethers';
import axios from 'axios';
import { config } from '../config.js';
import { FlashbotsRelay } from './flashbots.js';
import { MevBlockerRelay } from './mevblocker.js';
import { PreparedTransaction, RelayName, RelayResult, SpeedSnipeResult, NFTListing } from '../types.js';

/**
 * RelayRouter
 *
 * Strategies:
 *   fastest    — races Flashbots + MEV Blocker + public simultaneously
 *   flashbots  — Flashbots bundle only (MEV-protected)
 *   mevblocker — MEV Blocker only (free, frontrun protection + rebates)
 *   public     — Standard public mempool (fallback)
 */
export class RelayRouter {
  private provider: ethers.JsonRpcProvider;
  private wallet: ethers.Wallet;
  private flashbots: FlashbotsRelay;
  private mevblocker: MevBlockerRelay;

  private relayStats: Record<RelayName, { wins: number; avgLatency: number }> = {
    flashbots:  { wins: 0, avgLatency: 0 },
    mevblocker: { wins: 0, avgLatency: 0 },
    public:     { wins: 0, avgLatency: 0 },
  };

  constructor() {
    this.provider = new ethers.JsonRpcProvider(config.ethereum.rpcUrl);
    this.wallet = new ethers.Wallet(config.ethereum.privateKey, this.provider);
    this.flashbots = new FlashbotsRelay(this.provider);
    this.mevblocker = new MevBlockerRelay();
  }

  get walletAddress(): string {
    return this.wallet.address;
  }

  async getBalance(): Promise<string> {
    return ethers.formatEther(await this.provider.getBalance(this.wallet.address));
  }

  async executeSnipe(
    txData: { to: string; data: string; value: bigint },
    listing: NFTListing
  ): Promise<SpeedSnipeResult> {
    const start = Date.now();

    const prepared = await this.prepareTx(txData);
    const signedTx = await this.wallet.signTransaction(prepared);
    const txHash = ethers.keccak256(signedTx);

    console.log(`[Router] Signed tx: ${txHash} | strategy: ${config.relay.strategy}`);

    // Pre-flight simulation
    const sim = await this.flashbots.simulate(signedTx);
    if (!sim.success) {
      console.warn(`[Router] Simulation warn: ${sim.error} — proceeding`);
    } else {
      console.log(`[Router] Simulation OK, gas: ${sim.gasUsed}`);
    }

    let result: RelayResult;
    let allResults: RelayResult[] | undefined;

    switch (config.relay.strategy) {
      case 'fastest':
        ({ winner: result, all: allResults } = await this.raceAll(signedTx));
        break;
      case 'flashbots':
        result = await this.flashbots.sendBundle(signedTx, this.wallet);
        break;
      case 'mevblocker':
        result = await this.mevblocker.sendFastest(signedTx);
        break;
      default:
        result = await this.sendPublic(signedTx);
    }

    if (result.success) {
      this.updateStats(result.relay, result.latencyMs);
    }

    let confirmedTxHash = result.txHash;
    let blockNumber: number | undefined;

    if (result.success && confirmedTxHash) {
      const receipt = await this.waitForReceipt(confirmedTxHash, 60_000);
      if (receipt) {
        blockNumber = receipt.blockNumber;
        confirmedTxHash = receipt.hash;
        console.log(`[Router] ✅ Block ${blockNumber} via ${result.relay}`);
      }
    }

    return {
      success: result.success,
      listing,
      txHash: confirmedTxHash,
      error: result.error,
      timestamp: start,
      relay: result.relay,
      allRelayResults: allResults,
      latencyMs: Date.now() - start,
    };
  }

  private async raceAll(
    signedTx: string
  ): Promise<{ winner: RelayResult; all: RelayResult[] }> {
    const all: RelayResult[] = [];

    const tasks: Promise<RelayResult>[] = [
      this.flashbots.sendBundle(signedTx, this.wallet),
      this.mevblocker.sendFastest(signedTx),
      this.sendPublic(signedTx),
    ];

    const winner = await Promise.any(
      tasks.map(t =>
        t.then(result => {
          all.push(result);
          if (!result.success) throw new Error(result.error);
          return result;
        })
      )
    ).catch(() => ({
      relay: 'public' as RelayName,
      success: false,
      error: 'All relays failed',
      latencyMs: 0,
    }));

    Promise.allSettled(tasks).then(settled => {
      settled.forEach(s => {
        if (s.status === 'fulfilled' && !all.find(r => r.relay === s.value.relay)) {
          all.push(s.value);
        }
      });
    });

    return { winner, all };
  }

  private async sendPublic(signedTx: string): Promise<RelayResult> {
    const start = Date.now();
    try {
      const response = await axios.post(
        config.ethereum.rpcUrl,
        { jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: [signedTx] },
        { headers: { 'Content-Type': 'application/json' }, timeout: 10_000 }
      );
      if (response.data?.error) throw new Error(response.data.error.message);
      const txHash = response.data?.result;
      if (!txHash) throw new Error('No txHash from public RPC');
      return { relay: 'public', success: true, txHash, latencyMs: Date.now() - start };
    } catch (err) {
      return { relay: 'public', success: false, error: err instanceof Error ? err.message : String(err), latencyMs: Date.now() - start };
    }
  }

  private async prepareTx(
    txData: { to: string; data: string; value: bigint }
  ): Promise<PreparedTransaction> {
    const [nonce, feeData, gasEstimate] = await Promise.all([
      this.wallet.getNonce('pending'),
      this.provider.getFeeData(),
      this.provider.estimateGas({ from: this.wallet.address, ...txData }),
    ]);

    return {
      to: txData.to,
      data: txData.data,
      value: txData.value,
      gasLimit: (gasEstimate * 120n) / 100n,
      maxFeePerGas: feeData.maxFeePerGas ?? ethers.parseUnits(String(config.sniper.maxGasGwei), 'gwei'),
      maxPriorityFeePerGas: ethers.parseUnits(String(config.sniper.priorityFeeGwei), 'gwei'),
      nonce,
      chainId: config.ethereum.chainId,
      type: 2,
    };
  }

  private async waitForReceipt(txHash: string, timeoutMs: number): Promise<ethers.TransactionReceipt | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const receipt = await this.provider.getTransactionReceipt(txHash).catch(() => null);
      if (receipt) return receipt;
      await new Promise(r => setTimeout(r, 2_000));
    }
    return null;
  }

  private updateStats(relay: RelayName, latencyMs: number): void {
    const s = this.relayStats[relay];
    if (!s) return;
    s.wins++;
    s.avgLatency = (s.avgLatency * (s.wins - 1) + latencyMs) / s.wins;
  }

  getStats(): Record<RelayName, { wins: number; avgLatency: number }> {
    return { ...this.relayStats };
  }

  printStats(): string {
    const lines = (Object.entries(this.relayStats) as [RelayName, { wins: number; avgLatency: number }][])
      .filter(([, s]) => s.wins > 0)
      .sort(([, a], [, b]) => b.wins - a.wins)
      .map(([name, s]) => `  ${name}: ${s.wins} wins | avg ${s.avgLatency.toFixed(0)}ms`);
    return lines.length ? lines.join('\n') : '  No data yet';
  }
}

export const relayRouter = new RelayRouter();
