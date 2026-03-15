import axios, { AxiosInstance } from 'axios';
import { config } from './config.js';
import { FloorData, NFTListing, OpenSeaOrder, Trait } from './types.js';

export class OpenSeaClient {
  private http: AxiosInstance;

  constructor() {
    this.http = axios.create({
      baseURL: config.opensea.apiBase,
      headers: {
        'X-API-KEY': config.opensea.apiKey,
        'Accept': 'application/json',
      },
      timeout: 10_000,
    });
  }

  // ── Collection ──────────────────────────────────────────────────────────────

  async getCollection(slug: string): Promise<{ name: string; slug: string } | null> {
    try {
      const { data } = await this.http.get(`/collections/${slug}`);
      return { name: data.name, slug: data.collection };
    } catch {
      return null;
    }
  }

  async getFloorPrice(slug: string): Promise<FloorData | null> {
    try {
      const { data } = await this.http.get(`/collections/${slug}/stats`);
      const floor = data?.total?.floor_price;
      if (!floor) return null;
      return {
        floorPriceEth: parseFloat(floor),
        currency: 'ETH',
        updatedAt: Date.now(),
      };
    } catch {
      return null;
    }
  }

  // ── Listings ─────────────────────────────────────────────────────────────────

  async getActiveListing(contractAddress: string, tokenId: string): Promise<OpenSeaOrder | null> {
    try {
      const { data } = await this.http.get(
        `/orders/ethereum/seaport/listings`,
        {
          params: {
            asset_contract_address: contractAddress,
            token_ids: tokenId,
            order_by: 'eth_price',
            order_direction: 'asc',
            limit: 1,
          },
        }
      );
      return data?.orders?.[0] ?? null;
    } catch {
      return null;
    }
  }

  // ── NFT Metadata ──────────────────────────────────────────────────────────────

  async getNFTMetadata(contractAddress: string, tokenId: string): Promise<{
    name: string;
    imageUrl: string;
    traits: Trait[];
    rarityRank?: number;
  } | null> {
    try {
      const { data } = await this.http.get(
        `/chain/ethereum/contract/${contractAddress}/nfts/${tokenId}`
      );
      const nft = data?.nft;
      if (!nft) return null;

      return {
        name: nft.name ?? `#${tokenId}`,
        imageUrl: nft.image_url ?? '',
        traits: (nft.traits ?? []).map((t: { trait_type: string; value: string }) => ({
          traitType: t.trait_type,
          value: String(t.value),
        })),
        rarityRank: nft.rarity?.rank,
      };
    } catch {
      return null;
    }
  }

  // ── Stream event → NFTListing ─────────────────────────────────────────────────

  async parseStreamEvent(event: Record<string, unknown>): Promise<NFTListing | null> {
    try {
      const payload = event.payload as Record<string, unknown>;
      if (!payload) return null;

      const item = payload.item as Record<string, unknown>;
      const basePrice = payload.base_price as string;
      const orderHash = payload.order_hash as string;
      const maker = (payload.maker as Record<string, unknown>)?.address as string;

      if (!item || !basePrice || !orderHash) return null;

      // Parse chain/address from nft_id: "ethereum/0xabc.../1234"
      const nftId = item.nft_id as string;
      const parts = nftId.split('/');
      if (parts.length < 3) return null;

      const contractAddress = parts[1].toLowerCase();
      const tokenId = parts[2];
      const collectionSlug = (item.collection as Record<string, unknown>)?.slug as string;
      const collectionName = (item.collection as Record<string, unknown>)?.name as string;
      const permalink = item.permalink as string;

      const priceWei = BigInt(basePrice);
      const priceEth = parseFloat(basePrice) / 1e18;

      // Fetch order data for execution
      const orderData = await this.getActiveListing(contractAddress, tokenId);

      // Fetch metadata (non-blocking, best-effort)
      const meta = await this.getNFTMetadata(contractAddress, tokenId);

      return {
        tokenId,
        contractAddress,
        collectionSlug,
        collectionName,
        priceEth,
        priceWei,
        seller: maker,
        orderHash,
        orderData: orderData!,
        imageUrl: meta?.imageUrl,
        name: meta?.name ?? `#${tokenId}`,
        permalink,
        listedAt: Date.now(),
        rarityRank: meta?.rarityRank,
        traits: meta?.traits ?? [],
      };
    } catch (err) {
      console.error('[OpenSea] Failed to parse stream event:', err);
      return null;
    }
  }
}

export const openSeaClient = new OpenSeaClient();
