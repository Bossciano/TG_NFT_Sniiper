import { ethers } from 'ethers';
import { config } from './config.js';
import { relayRouter } from './relays/router.js';
import { testMode } from './testmode.js';
import { NFTListing, SpeedSnipeResult, DryRunResult } from './types.js';

const SEAPORT_ABI = [
  'function fulfillOrder(tuple(tuple(address offerer, address zone, tuple(uint8 itemType, address token, uint256 identifierOrCriteria, uint256 startAmount, uint256 endAmount)[] offer, tuple(uint8 itemType, address token, uint256 identifierOrCriteria, uint256 startAmount, uint256 endAmount, address recipient)[] consideration, uint8 orderType, uint256 startTime, uint256 endTime, bytes32 zoneHash, uint256 salt, bytes32 conduitKey, uint256 totalOriginalConsiderationItems) parameters, bytes signature) order, bytes32 fulfillerConduitKey) external payable returns (bool fulfilled)',
];

export class SnipeExecutor {
  private provider: ethers.JsonRpcProvider;
  private wallet: ethers.Wallet;
  private seaportInterface: ethers.Interface;

  constructor() {
    this.provider = new ethers.JsonRpcProvider(config.ethereum.rpcUrl);
    this.wallet = new ethers.Wallet(config.ethereum.privateKey, this.provider);
    this.seaportInterface = new ethers.Interface(SEAPORT_ABI);
  }

  get walletAddress(): string {
    return relayRouter.walletAddress;
  }

  async getBalance(): Promise<string> {
    return relayRouter.getBalance();
  }

  async isGasAcceptable(): Promise<boolean> {
    const fee = await this.provider.getFeeData();
    const current = fee.maxFeePerGas ?? 0n;
    return current <= ethers.parseUnits(String(config.sniper.maxGasGwei), 'gwei');
  }

  // ── Main execute — routes to dry-run or live ──────────────────────────────────

  async executeBuy(listing: NFTListing): Promise<SpeedSnipeResult | DryRunResult> {
    const calldata = this.buildSeaportCalldata(listing);

    if (testMode.isEnabled) {
      return testMode.dryRun(listing, calldata);
    }

    return this.executeLive(listing, calldata);
  }

  // ── Live execution ────────────────────────────────────────────────────────────

  private async executeLive(listing: NFTListing, calldata: string): Promise<SpeedSnipeResult> {
    const timestamp = Date.now();

    if (!listing.orderData) {
      return this.fail(listing, 'No order data available', timestamp);
    }

    if (!(await this.isGasAcceptable())) {
      return this.fail(listing, `Gas too high (max: ${config.sniper.maxGasGwei} gwei)`, timestamp);
    }

    const balance = await this.provider.getBalance(this.wallet.address);
    if (balance < listing.priceWei) {
      return this.fail(
        listing,
        `Insufficient balance. Have ${ethers.formatEther(balance)} ETH, need ${listing.priceEth} ETH`,
        timestamp
      );
    }

    console.log(`[Executor] 🚀 LIVE: ${listing.collectionName} #${listing.tokenId} @ ${listing.priceEth} ETH`);

    const result = await relayRouter.executeSnipe(
      { to: config.ethereum.seaportAddress, data: calldata, value: listing.priceWei },
      listing
    );

    if (result.success) {
      console.log(`[Executor] ✅ ${result.relay} | ${result.latencyMs}ms | tx: ${result.txHash}`);
    } else {
      console.error(`[Executor] ❌ ${result.error}`);
    }

    return result;
  }

  private buildSeaportCalldata(listing: NFTListing): string {
    const params = listing.orderData.protocol_data.parameters;
    const order = {
      parameters: {
        offerer: params.offerer,
        zone: params.zone,
        offer: params.offer.map(o => ({
          itemType: o.itemType,
          token: o.token,
          identifierOrCriteria: BigInt(o.identifierOrCriteria),
          startAmount: BigInt(o.startAmount),
          endAmount: BigInt(o.endAmount),
        })),
        consideration: params.consideration.map(c => ({
          itemType: c.itemType,
          token: c.token,
          identifierOrCriteria: BigInt(c.identifierOrCriteria),
          startAmount: BigInt(c.startAmount),
          endAmount: BigInt(c.endAmount),
          recipient: c.recipient,
        })),
        orderType: params.orderType,
        startTime: BigInt(params.startTime),
        endTime: BigInt(params.endTime),
        zoneHash: params.zoneHash,
        salt: BigInt(params.salt),
        conduitKey: params.conduitKey,
        totalOriginalConsiderationItems: params.totalOriginalConsiderationItems,
      },
      signature: listing.orderData.protocol_data.signature,
    };

    return this.seaportInterface.encodeFunctionData('fulfillOrder', [
      order,
      config.ethereum.seaportConduitKey,
    ]);
  }

  private fail(listing: NFTListing, error: string, timestamp: number): SpeedSnipeResult {
    return { success: false, listing, error, timestamp, relay: 'public', latencyMs: 0 };
  }
}

export const executor = new SnipeExecutor();
