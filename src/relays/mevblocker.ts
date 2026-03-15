import axios from 'axios';
import { config } from '../config.js';
import { RelayResult } from '../types.js';

/**
 * MEV Blocker (by CoW Protocol)
 *
 * Free, no auth required. Sends txs to a network of MEV-aware builders
 * that actively block frontrunning and backrunning. Also rebates any
 * MEV value extracted back to the sender.
 *
 * Best for: protection + rebates. Slightly slower than Bloxroute BDN,
 * but free and excellent frontrun protection.
 *
 * Docs: https://mevblocker.io
 * RPC:  https://rpc.mevblocker.io
 *
 * Advanced endpoints (faster, more aggressive):
 *   /noreverts  — only include if tx doesn't revert
 *   /fullprivacy — never share with searchers, just builders
 *   /fast       — faster inclusion, less protection
 */
export class MevBlockerRelay {

  // ── Send via MEV Blocker ──────────────────────────────────────────────────────

  async send(signedTx: string, mode: MevBlockerMode = 'default'): Promise<RelayResult> {
    const start = Date.now();
    const endpoint = this.getEndpoint(mode);

    try {
      const response = await axios.post(
        endpoint,
        { jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: [signedTx] },
        { headers: { 'Content-Type': 'application/json' }, timeout: 10_000 }
      );

      if (response.data?.error) {
        throw new Error(response.data.error.message ?? JSON.stringify(response.data.error));
      }

      const txHash = response.data?.result;
      if (!txHash) throw new Error('No tx hash returned from MEV Blocker');

      console.log(`[MEV Blocker] tx submitted (${mode}): ${txHash}`);

      return {
        relay: 'mevblocker',
        success: true,
        txHash,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      return {
        relay: 'mevblocker',
        success: false,
        error: err instanceof Error ? err.message : String(err),
        latencyMs: Date.now() - start,
      };
    }
  }

  // ── Race all modes ────────────────────────────────────────────────────────────

  async sendFastest(signedTx: string): Promise<RelayResult> {
    // Race all three MEV Blocker endpoints — return first success
    const race = await Promise.any([
      this.send(signedTx, 'fast'),
      this.send(signedTx, 'noreverts'),
      this.send(signedTx, 'default'),
    ]).catch(err => ({
      relay: 'mevblocker' as const,
      success: false,
      error: 'All MEV Blocker endpoints failed',
      latencyMs: 0,
    }));

    return race;
  }

  private getEndpoint(mode: MevBlockerMode): string {
    switch (mode) {
      case 'noreverts':   return `${config.relay.mevBlockerRpc}/noreverts`;
      case 'fullprivacy': return `${config.relay.mevBlockerRpc}/fullprivacy`;
      case 'fast':        return `${config.relay.mevBlockerRpc}/fast`;
      default:            return config.relay.mevBlockerRpc;
    }
  }
}

export type MevBlockerMode = 'default' | 'noreverts' | 'fullprivacy' | 'fast';
