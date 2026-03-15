import dotenv from 'dotenv';
dotenv.config();

function required(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required env var: ${key}`);
  return val;
}

function optional(key: string, fallback: string): string {
  return process.env[key] ?? fallback;
}

export const config = {
  telegram: {
    botToken: required('TELEGRAM_BOT_TOKEN'),
    allowedUserIds: optional('ALLOWED_USER_IDS', '')
      .split(',')
      .map(id => parseInt(id.trim(), 10))
      .filter(id => !isNaN(id)),
  },
  opensea: {
    apiKey: required('OPENSEA_API_KEY'),
    streamUrl: 'wss://stream.openseabeta.com/socket',
    apiBase: 'https://api.opensea.io/api/v2',
  },
  ethereum: {
    rpcUrl: required('ETH_RPC_URL'),
    privateKey: required('WALLET_PRIVATE_KEY'),
    seaportAddress: '0x0000000000000068F116a894984e2DB1123eB395', // Seaport 1.6
    seaportConduitKey: '0x0000007b02230091a7ed01230072f7006a004d60a8d4e71d599b8104250f0000',
    chainId: 1,
  },
  sniper: {
    maxSnipeEth: parseFloat(optional('MAX_SNIPE_ETH', '0.5')),
    defaultSlippage: parseFloat(optional('DEFAULT_SLIPPAGE', '5')),
    maxGasGwei: parseFloat(optional('MAX_GAS_GWEI', '80')),
    priorityFeeGwei: parseFloat(optional('PRIORITY_FEE_GWEI', '2')),
    notifyOnly: optional('NOTIFY_ONLY', 'true') === 'true',
  },
  relay: {
    // Flashbots
    flashbotsAuthKey: optional('FLASHBOTS_AUTH_KEY', ''),   // separate signing key
    flashbotsRpc: 'https://relay.flashbots.net',
    flashbotsProtectRpc: 'https://rpc.flashbots.net',

    // MEV Blocker (CoW Protocol) — no key needed
    mevBlockerRpc: 'https://rpc.mevblocker.io',

    // Strategy: 'fastest' = race all, 'flashbots' | 'mevblocker' | 'public'
    strategy: optional('RELAY_STRATEGY', 'fastest') as
      'fastest' | 'flashbots' | 'mevblocker' | 'public',

    // How many blocks to target for Flashbots bundles
    flashbotsTargetBlocks: parseInt(optional('FLASHBOTS_TARGET_BLOCKS', '3'), 10),
  },
  dashboard: {
    enabled: optional('DASHBOARD_ENABLED', 'true') === 'true',
    port: parseInt(optional('DASHBOARD_PORT', '3000'), 10),
    token: optional('DASHBOARD_TOKEN', ''),
  },
} as const;
