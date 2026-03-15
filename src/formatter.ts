import { NFTListing, SnipeResult, SnipeTarget, WatchedCollection } from './types.js';

export function formatListingAlert(target: SnipeTarget): string {
  const { listing, reason } = target;
  const traits =
    listing.traits && listing.traits.length > 0
      ? listing.traits
          .slice(0, 5)
          .map(t => `  • ${t.traitType}: ${t.value}`)
          .join('\n')
      : '  —';

  return [
    `🎯 *SNIPE TARGET DETECTED*`,
    ``,
    `📦 Collection: [${escMd(listing.collectionName)}](${listing.permalink})`,
    `🔢 Token: \`#${listing.tokenId}\``,
    `💰 Price: \`${listing.priceEth.toFixed(4)} ETH\``,
    listing.rarityRank ? `✨ Rarity Rank: \`#${listing.rarityRank}\`` : null,
    `📊 Match Reason: ${escMd(reason)}`,
    ``,
    `🎨 Traits:`,
    traits,
    ``,
    `🔗 [View on OpenSea](${listing.permalink})`,
    `⏱️ Listed: ${timeAgo(listing.listedAt)}`,
  ]
    .filter(l => l !== null)
    .join('\n');
}

export function formatSnipeResult(result: SnipeResult): string {
  // SpeedSnipeResult has relay & latency info
  const speed = result as import('./types.js').SpeedSnipeResult;
  const relayLine = speed.relay ? `⚡ Relay: \`${speed.relay}\`` : null;
  const latencyLine = speed.latencyMs ? `🕐 Latency: \`${speed.latencyMs}ms\`` : null;

  if (result.success) {
    return [
      `✅ *SNIPE EXECUTED*`,
      ``,
      `📦 ${escMd(result.listing.collectionName)} \`#${result.listing.tokenId}\``,
      `💰 Paid: \`${result.listing.priceEth.toFixed(4)} ETH\``,
      result.gasPaidEth ? `⛽ Gas: \`${result.gasPaidEth.toFixed(6)} ETH\`` : null,
      relayLine,
      latencyLine,
      ``,
      `🔗 [View Tx on Etherscan](https://etherscan.io/tx/${result.txHash})`,
    ]
      .filter(Boolean)
      .join('\n');
  } else {
    return [
      `❌ *SNIPE FAILED*`,
      ``,
      `📦 ${escMd(result.listing.collectionName)} \`#${result.listing.tokenId}\``,
      `💰 Target Price: \`${result.listing.priceEth.toFixed(4)} ETH\``,
      relayLine,
      `⚠️ Error: ${escMd(result.error ?? 'Unknown error')}`,
    ].filter(Boolean).join('\n');
  }
}

export function formatCollectionList(collections: WatchedCollection[]): string {
  if (collections.length === 0) {
    return '📭 *No collections watched*\n\nAdd one with /watch';
  }

  const lines = collections.map((c, i) =>
    `${i + 1}\\. *${escMd(c.name)}* \\(\`${c.slug}\`\\)\n   Max: \`${c.maxPriceEth} ETH\`${c.minRarityRank ? ` | Rarity: top \\#${c.minRarityRank}` : ''}`
  );

  return [`👀 *Watching ${collections.length} collection(s)*`, '', ...lines].join('\n');
}

export function formatStatus(
  isRunning: boolean,
  walletAddress: string,
  balance: string,
  notifyOnly: boolean,
  collectionCount: number
): string {
  return [
    `🤖 *NFT Sniper Bot Status*`,
    ``,
    `${isRunning ? '🟢' : '🔴'} Engine: ${isRunning ? 'Running' : 'Stopped'}`,
    `📡 Mode: ${notifyOnly ? '🔔 Notify Only' : '⚡ Auto-Buy'}`,
    `👛 Wallet: \`${walletAddress.slice(0, 6)}...${walletAddress.slice(-4)}\``,
    `💰 Balance: \`${parseFloat(balance).toFixed(4)} ETH\``,
    `👀 Watching: ${collectionCount} collection(s)`,
  ].join('\n');
}

export function formatHelp(): string {
  return [
    `🤖 *NFT Sniper Bot — Commands*`,
    ``,
    `*Collection Management*`,
    `/watch \\<slug\\> \\<maxEth\\> — Watch a collection`,
    `/unwatch \\<slug\\> — Stop watching`,
    `/setprice \\<slug\\> \\<maxEth\\> — Update max price`,
    `/list — Show watched collections`,
    ``,
    `*Smart Filters*`,
    `/filters \\<slug\\> — Show active filters`,
    `/trait add \\<slug\\> \\<type\\> \\<value\\> — Add trait filter`,
    `/trait remove \\<slug\\> \\<type\\> \\<value\\> — Remove trait`,
    `/trait logic \\<slug\\> AND\\|OR — Match all or any trait`,
    `/trait clear \\<slug\\> — Remove all traits`,
    `/rarity \\<slug\\> \\<maxRank\\|off\\> — Rarity rank filter`,
    `/floordiscount \\<slug\\> \\<pct\\|off\\> — Floor discount filter`,
    `/filtertest \\<slug\\> — Preview filter vs current floor`,
    ``,
    `*Bot Control*`,
    `/start — Start the engine`,
    `/stop — Stop the engine`,
    `/status — Show wallet & engine status`,
    `/testmode \\[on|off\\] — Toggle dry\\-run mode`,
    ``,
    `*Info*`,
    `/floor \\<slug\\> — Get current floor price`,
    `/history — Recent snipes \\(from DB\\)`,
    `/stats — Win rate, ETH spent, avg latency`,
    `/relaystats — Relay performance \\(from DB\\)`,
    `/paperstats — Paper trade summary`,
    `/papertrades — Recent dry\\-run results`,
    `/help — This message`,
    ``,
    `💡 *Example:*`,
    `/watch boredapeyachtclub 15\\.5`,
  ].join('\n');
}

export function formatDryRun(result: import('./types.js').DryRunResult): string {
  const { listing, simulationSuccess, simulatedGasUsed, estimatedGasCostEth, wouldHaveSucceeded, rejectionReason } = result;

  const simLine = simulationSuccess
    ? `✅ Simulation passed`
    : `❌ Simulation failed`;

  const gasLine = simulatedGasUsed
    ? `⛽ Est\\. gas: \`${Number(simulatedGasUsed).toLocaleString()}\` units`
    : null;

  const costLine = estimatedGasCostEth
    ? `💸 Est\\. gas cost: \`${estimatedGasCostEth.toFixed(6)} ETH\``
    : null;

  return [
    `🧪 *DRY\\-RUN ALERT* \\(test mode\\)`,
    ``,
    `📦 [${escMd(listing.collectionName)}](${listing.permalink})`,
    `🔢 Token: \`#${listing.tokenId}\``,
    `💰 Price: \`${listing.priceEth.toFixed(4)} ETH\``,
    listing.rarityRank ? `✨ Rarity: \`#${listing.rarityRank}\`` : null,
    ``,
    simLine,
    gasLine,
    costLine,
    rejectionReason ? `⚠️ ${escMd(rejectionReason)}` : null,
    ``,
    `_No ETH was spent\\._`,
  ].filter(l => l !== null).join('\n');
}

export function formatPaperStats(stats: import('./types.js').PaperTradeStats): string {
  const winRate = stats.totalOpportunities > 0
    ? ((stats.wouldHaveSucceeded / stats.totalOpportunities) * 100).toFixed(1)
    : '0';

  return [
    `🧪 *Paper Trade Stats*`,
    ``,
    `📊 Opportunities caught: ${stats.totalOpportunities}`,
    `✅ Would succeed: ${stats.wouldHaveSucceeded} \\(${escMd(winRate)}%\\)`,
    `❌ Would fail: ${stats.wouldHaveFailed}`,
    `💰 Virtual ETH \\(not spent\\): \`${stats.totalVirtualEthSpent.toFixed(4)} ETH\``,
    stats.avgSimGasUsed ? `⛽ Avg gas used: \`${Math.round(stats.avgSimGasUsed).toLocaleString()}\`` : null,
    stats.bestOpportunity
      ? `\n🏆 Best opportunity:\n   ${escMd(stats.bestOpportunity.collectionName)} \\#${stats.bestOpportunity.tokenId} @ \`${stats.bestOpportunity.priceEth.toFixed(4)} ETH\``
      : null,
  ].filter(Boolean).join('\n');
}

export function escMd(text: string): string {
  // Escape MarkdownV2 special characters
  return text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\$&');
}

function timeAgo(ts: number): string {
  const diff = Math.floor((Date.now() - ts) / 1000);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

export function formatScoredAlert(scored: import('./types.js').ScoredTarget): string {
  const { listing, priority, discountPct, discountEth } = scored;

  const priorityHeader = priority === 'hot'
    ? `🔴 *HOT SNIPE* — ${escMd(discountPct.toFixed(1))}% below your max`
    : priority === 'good'
    ? `🟡 *GOOD DEAL* — ${escMd(discountPct.toFixed(1))}% below your max`
    : `🟢 *SNIPE TARGET*`;

  const traits = listing.traits?.slice(0, 4)
    .map(t => `  • ${escMd(t.traitType)}: ${escMd(t.value)}`)
    .join('\n') ?? '  —';

  return [
    priorityHeader,
    ``,
    `📦 [${escMd(listing.collectionName)}](${listing.permalink})`,
    `🔢 Token: \`#${listing.tokenId}\``,
    `💰 Price: \`${listing.priceEth.toFixed(4)} ETH\``,
    `💸 Saving: \`${discountEth.toFixed(4)} ETH\` vs your max`,
    listing.rarityRank ? `✨ Rarity: \`#${listing.rarityRank}\`` : null,
    ``,
    `🎨 Traits:`,
    traits,
  ].filter(l => l !== null).join('\n');
}

export function formatMissedSnipe(missed: import('./types.js').MissedSnipe): string {
  const reasonText: Record<string, string> = {
    outbid:    '⚡ Sold to a faster buyer',
    too_slow:  '⏱️ Tx confirmed too late',
    cancelled: '🚫 Seller cancelled',
    expired:   '⌛ Listing expired',
  };

  return [
    `😤 *MISSED SNIPE*`,
    ``,
    `📦 ${escMd(missed.listing.collectionName)} \`#${missed.listing.tokenId}\``,
    `💰 Was listed at: \`${missed.listing.priceEth.toFixed(4)} ETH\``,
    `❓ Reason: ${reasonText[missed.reason] ?? missed.reason}`,
    ``,
    `_Use /digest to review over time\\._`,
  ].join('\n');
}

export function formatDigest(digest: import('./types.js').DigestData): string {
  const winRate = digest.snipeAttempts > 0
    ? ((digest.snipeSuccesses / digest.snipeAttempts) * 100).toFixed(0)
    : '—';

  const topLine = digest.topOpportunity
    ? `\n🏆 Best: ${escMd(digest.topOpportunity.collectionName)} \\#${digest.topOpportunity.tokenId} @ \`${digest.topOpportunity.priceEth.toFixed(4)} ETH\` \\(${escMd(digest.topOpportunity.discountPct.toFixed(1))}% below max\\)`
    : '';

  return [
    `📊 *Daily Digest — Last ${digest.periodHours}h*`,
    ``,
    `👀 Opportunities caught: ${digest.opportunities}`,
    `🔴 Hot alerts: ${digest.hotAlerts}`,
    `⚡ Snipe attempts: ${digest.snipeAttempts}`,
    `✅ Successes: ${digest.snipeSuccesses} \\(${escMd(winRate)}%\\)`,
    `😤 Missed snipes: ${digest.missedSnipes}`,
    `💰 ETH spent: \`${digest.ethSpent.toFixed(4)}\``,
    topLine,
  ].filter(Boolean).join('\n');
}
