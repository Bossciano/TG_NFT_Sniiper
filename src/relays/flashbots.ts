import { ethers } from 'ethers';
import { createHash, createHmac } from 'crypto';
import axios from 'axios';
import { config } from './config.js';
import { PreparedTransaction, RelayResult, BundleSimResult } from './types.js';

/**
 * Flashbots Relay
 *
 * Two modes:
 *   1. Bundle submission (eth_sendBundle) — target specific blocks, MEV-protected
 *   2. Protect RPC (eth_sendRawTransaction) — simple drop-in, no frontrunning
 *
 * Docs: https://docs.flashbots.net/flashbots-auction/searchers/advanced/rpc-endpoint
 */
export class FlashbotsRelay {
  private authWallet: ethers.Wallet;
  private provider: ethers.JsonRpcProvider;

  constructor(provider: ethers.JsonRpcProvider) {
    this.provider = provider;

    // Flashbots requires a separate key to sign the X-Flashbots-Signature header.
    // If no dedicated key provided, generate a fresh ephemeral one (still works).
    const authKey = config.relay.flashbotsAuthKey || ethers.Wallet.createRandom().privateKey;
    this.authWallet = new ethers.Wallet(authKey);
  }

  // ── Bundle Submission ────────────────────────────────────────────────────────

  async sendBundle(
    signedTx: string,
    wallet: ethers.Wallet
  ): Promise<RelayResult> {
    const start = Date.now();

    try {
      const block = await this.provider.getBlockNumber();
      const targetBlocks = config.relay.flashbotsTargetBlocks;

      // Submit to multiple target blocks in parallel for higher inclusion chance
      const submissions = await Promise.allSettled(
        Array.from({ length: targetBlocks }, (_, i) =>
          this.submitBundle(signedTx, block + 1 + i)
        )
      );

      const first = submissions.find(r => r.status === 'fulfilled') as
        | PromiseFulfilledResult<{ bundleHash: string }>
        | undefined;

      if (!first) {
        const err = (submissions[0] as PromiseRejectedResult).reason;
        throw new Error(err?.message ?? 'All bundle submissions failed');
      }

      const bundleHash = first.value.bundleHash;
      console.log(`[Flashbots] Bundle submitted: ${bundleHash} (blocks ${block + 1}–${block + targetBlocks})`);

      // Wait for inclusion (poll up to 25s / ~2 blocks)
      const txHash = await this.waitForInclusion(wallet, 25_000);

      return {
        relay: 'flashbots',
        success: !!txHash,
        txHash: txHash ?? undefined,
        bundleHash,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      return {
        relay: 'flashbots',
        success: false,
        error: err instanceof Error ? err.message : String(err),
        latencyMs: Date.now() - start,
      };
    }
  }

  // ── Protect RPC (simpler, no bundle logic) ────────────────────────────────────

  async sendViaProtectRpc(signedTx: string): Promise<RelayResult> {
    const start = Date.now();
    try {
      const response = await axios.post(
        config.relay.flashbotsProtectRpc,
        { jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: [signedTx] },
        { headers: { 'Content-Type': 'application/json' }, timeout: 10_000 }
      );

      const txHash = response.data?.result;
      if (!txHash) throw new Error(response.data?.error?.message ?? 'No tx hash returned');

      console.log(`[Flashbots Protect] tx: ${txHash}`);
      return { relay: 'flashbots', success: true, txHash, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        relay: 'flashbots',
        success: false,
        error: err instanceof Error ? err.message : String(err),
        latencyMs: Date.now() - start,
      };
    }
  }

  // ── Simulate bundle before sending ───────────────────────────────────────────

  async simulate(signedTx: string): Promise<BundleSimResult> {
    try {
      const block = await this.provider.getBlockNumber();
      const body = {
        jsonrpc: '2.0',
        id: 1,
        method: 'eth_callBundle',
        params: [{
          txs: [signedTx],
          blockNumber: `0x${(block + 1).toString(16)}`,
          stateBlockNumber: 'latest',
        }],
      };

      const sig = await this.signBody(JSON.stringify(body));
      const response = await axios.post(config.relay.flashbotsRpc, body, {
        headers: {
          'Content-Type': 'application/json',
          'X-Flashbots-Signature': sig,
        },
        timeout: 10_000,
      });

      const result = response.data?.result;
      if (result?.error) {
        return { success: false, error: result.error };
      }

      const gasUsed = result?.results?.[0]?.gasUsed
        ? BigInt(result.results[0].gasUsed)
        : undefined;

      return { success: true, gasUsed };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  // ── Private helpers ───────────────────────────────────────────────────────────

  private async submitBundle(
    signedTx: string,
    targetBlock: number
  ): Promise<{ bundleHash: string }> {
    const body = {
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_sendBundle',
      params: [{
        txs: [signedTx],
        blockNumber: `0x${targetBlock.toString(16)}`,
        minTimestamp: 0,
        maxTimestamp: 0,
      }],
    };

    const sig = await this.signBody(JSON.stringify(body));

    const response = await axios.post(config.relay.flashbotsRpc, body, {
      headers: {
        'Content-Type': 'application/json',
        'X-Flashbots-Signature': sig,
      },
      timeout: 8_000,
    });

    const bundleHash = response.data?.result?.bundleHash;
    if (!bundleHash) throw new Error(response.data?.error?.message ?? 'No bundle hash');
    return { bundleHash };
  }

  private async signBody(body: string): Promise<string> {
    const bodyHash = createHash('sha256').update(body).digest('hex');
    const signature = await this.authWallet.signMessage(bodyHash);
    return `${this.authWallet.address}:${signature}`;
  }

  private async waitForInclusion(
    wallet: ethers.Wallet,
    timeoutMs: number
  ): Promise<string | null> {
    const deadline = Date.now() + timeoutMs;
    const nonce = await wallet.getNonce();

    while (Date.now() < deadline) {
      await sleep(2_000);
      try {
        const currentNonce = await this.provider.getTransactionCount(wallet.address, 'latest');
        if (currentNonce > nonce) {
          // Nonce was consumed — tx landed. Look up hash via receipts
          // In production you'd track the hash from the signed tx
          return 'included'; // caller should check on-chain
        }
      } catch { /* retry */ }
    }

    return null;
  }
}

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }
