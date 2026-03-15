import { Telegraf } from 'telegraf';
import { config } from './config.js';
import { snipeEngine } from './engine.js';
import { executor } from './executor.js';
import { openSeaClient } from './opensea.js';
import { testMode } from './testmode.js';
import { alertManager } from './alerts.js';
import { filterEngine } from './filters.js';
import {
  formatCollectionList,
  formatDigest,
  formatDryRun,
  formatHelp,
  formatMissedSnipe,
  formatPaperStats,
  formatScoredAlert,
  formatSnipeResult,
  formatStatus,
  escMd,
} from './formatter.js';
import {
  DigestData,
  DryRunResult,
  MissedSnipe,
  NFTListing,
  ScoredTarget,
  SnipeResult,
  SpeedSnipeResult,
} from './types.js';

export function createBot(): Telegraf {
  const bot = new Telegraf(config.telegram.botToken);

  // ── Auth Middleware ──────────────────────────────────────────────────────────

  bot.use(async (ctx, next) => {
    const userId = ctx.from?.id;
    if (!userId) return;

    // If no allowlist configured, allow everyone (useful for testing)
    if (config.telegram.allowedUserIds.length === 0) return next();

    if (!config.telegram.allowedUserIds.includes(userId)) {
      await ctx.reply('⛔ Unauthorized. This bot is private.');
      return;
    }

    return next();
  });

  // ── Commands ─────────────────────────────────────────────────────────────────

  bot.command('start', async ctx => {
    try {
      await snipeEngine.start();
      await ctx.replyWithMarkdownV2(
        `🚀 *Snipe engine started\\!*\n\nUse /watch to add a collection\\.`
      );
    } catch (err) {
      await ctx.reply(`❌ Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  bot.command('stop', async ctx => {
    snipeEngine.stop();
    await ctx.replyWithMarkdownV2(`🔴 *Engine stopped\\.*`);
  });

  bot.command('status', async ctx => {
    try {
      const balance = await executor.getBalance();
      const collections = snipeEngine.getCollections();
      const msg = formatStatus(
        true,
        executor.walletAddress,
        balance,
        config.sniper.notifyOnly,
        collections.length
      );
      await ctx.replyWithMarkdownV2(msg);
    } catch (err) {
      await ctx.reply(`❌ Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  bot.command('watch', async ctx => {
    const args = ctx.message.text.split(' ').slice(1);
    if (args.length < 2) {
      await ctx.reply('Usage: /watch <collection-slug> <max-price-eth>\nExample: /watch boredapeyachtclub 15.5');
      return;
    }

    const [slug, priceStr] = args;
    const maxPriceEth = parseFloat(priceStr);

    if (isNaN(maxPriceEth) || maxPriceEth <= 0) {
      await ctx.reply('❌ Invalid price. Use a positive number like: 15.5');
      return;
    }

    const loading = await ctx.reply(`🔍 Looking up collection ${slug}...`);

    const col = await snipeEngine.addCollection(slug, maxPriceEth, ctx.from!.id);

    await ctx.telegram.deleteMessage(ctx.chat.id, loading.message_id);

    if (!col) {
      await ctx.reply(`❌ Collection "${slug}" not found on OpenSea. Check the slug.`);
      return;
    }

    await ctx.replyWithMarkdownV2(
      `✅ *Watching\\!*\n\n📦 ${escMd(col.name)}\n💰 Max price: \`${col.maxPriceEth} ETH\`\n\n_Listening for new listings\\.\\.\\._`
    );
  });

  bot.command('unwatch', async ctx => {
    const slug = ctx.message.text.split(' ')[1];
    if (!slug) {
      await ctx.reply('Usage: /unwatch <collection-slug>');
      return;
    }

    const removed = snipeEngine.removeCollection(slug);
    if (removed) {
      await ctx.replyWithMarkdownV2(`✅ Stopped watching \`${escMd(slug)}\``);
    } else {
      await ctx.reply(`❌ Collection "${slug}" not in watchlist`);
    }
  });

  bot.command('setprice', async ctx => {
    const args = ctx.message.text.split(' ').slice(1);
    if (args.length < 2) {
      await ctx.reply('Usage: /setprice <slug> <new-max-eth>');
      return;
    }
    const [slug, priceStr] = args;
    const newPrice = parseFloat(priceStr);
    if (isNaN(newPrice) || newPrice <= 0) {
      await ctx.reply('❌ Invalid price');
      return;
    }
    const ok = snipeEngine.updateMaxPrice(slug, newPrice);
    if (ok) {
      await ctx.replyWithMarkdownV2(`✅ Updated max price for \`${escMd(slug)}\` to \`${newPrice} ETH\``);
    } else {
      await ctx.reply(`❌ Collection "${slug}" not found in watchlist`);
    }
  });

  bot.command('list', async ctx => {
    const collections = snipeEngine.getCollections();
    await ctx.replyWithMarkdownV2(formatCollectionList(collections));
  });

  bot.command('floor', async ctx => {
    const slug = ctx.message.text.split(' ')[1];
    if (!slug) {
      await ctx.reply('Usage: /floor <collection-slug>');
      return;
    }

    const loading = await ctx.reply(`📊 Fetching floor for ${slug}...`);
    const floor = await openSeaClient.getFloorPrice(slug);

    await ctx.telegram.deleteMessage(ctx.chat.id, loading.message_id);

    if (!floor) {
      await ctx.reply(`❌ Could not fetch floor price for "${slug}"`);
      return;
    }

    await ctx.replyWithMarkdownV2(
      `📊 *Floor: \`${escMd(slug)}\`*\n\n💰 \`${floor.floorPriceEth} ETH\``
    );
  });

  bot.command('history', async ctx => {
    const results = snipeEngine.getHistory(10);
    if (results.length === 0) {
      await ctx.reply('📭 No snipes executed yet.');
      return;
    }

    const lines = results.map((r, i) => {
      const icon = r.success ? '✅' : '❌';
      const relay = r.relay ? ` [${r.relay}]` : '';
      const latency = r.latency_ms ? ` ${r.latency_ms}ms` : '';
      const tx = r.tx_hash ? `\n   🔗 ${r.tx_hash.slice(0, 14)}...` : '';
      return `${i + 1}. ${icon} ${r.collection_name} #${r.token_id} @ ${r.price_eth.toFixed(4)} ETH${relay}${latency}${tx}`;
    });

    await ctx.reply(['📋 Recent Snipes (persisted):', '', ...lines].join('\n'));
  });

  bot.command('stats', async ctx => {
    const s = snipeEngine.getStats();
    const winRate = s.total > 0 ? ((s.successes / s.total) * 100).toFixed(1) : '0';
    await ctx.reply([
      '📊 Snipe Stats',
      '',
      `Total attempts:   ${s.total}`,
      `✅ Successes:      ${s.successes} (${winRate}%)`,
      `❌ Failures:       ${s.failures}`,
      `💰 ETH spent:      ${s.totalEthSpent.toFixed(4)} ETH`,
      s.cheapestSnipe   ? `🏷️ Cheapest snipe: ${s.cheapestSnipe.toFixed(4)} ETH` : '',
      s.avgLatencyMs    ? `⚡ Avg latency:    ${s.avgLatencyMs.toFixed(0)}ms` : '',
    ].filter(Boolean).join('\n'));
  });

  bot.command('help', async ctx => {
    await ctx.replyWithMarkdownV2(formatHelp());
  });

  bot.command('relaystats', async ctx => {
    const rows = snipeEngine.getRelayStats();
    const lines = rows.length
      ? rows.map(r =>
          `  ${r.relay}: ${r.wins}/${r.total} wins | avg ${r.avg_latency_ms.toFixed(0)}ms`
        )
      : ['  No data yet — snipes will populate this.'];

    await ctx.reply([
      '⚡ Relay Performance (persisted)',
      '',
      ...lines,
      '',
      `📡 Current strategy: ${config.relay.strategy}`,
    ].join('\n'));
  });

  bot.command('relay', async ctx => {
    const strategy = ctx.message.text.split(' ')[1];
    const valid = ['fastest', 'flashbots', 'mevblocker', 'public'];

    if (!strategy || !valid.includes(strategy)) {
      await ctx.reply(
        `Usage: /relay <strategy>\n\nOptions:\n${valid.map(s => `  • ${s}`).join('\n')}\n\nCurrent: ${config.relay.strategy}`
      );
      return;
    }

    snipeEngine.setRelayStrategy(strategy); // persists to DB
    await ctx.reply(`✅ Relay strategy set to: ${strategy} (saved — survives restarts)`);
  });

  bot.command('testmode', async ctx => {
    const arg = ctx.message.text.split(' ')[1];

    if (arg === 'on') {
      testMode.enable();
    } else if (arg === 'off') {
      testMode.disable();
    } else {
      // toggle
      testMode.toggle();
    }

    const isOn = testMode.isEnabled;
    await ctx.replyWithMarkdownV2(
      isOn
        ? `🧪 *Test mode ON*\n\nAll snipes will be simulated — no ETH spent\\.\nUse /paperstats to review results\\.`
        : `🔴 *Test mode OFF*\n\nLive mode active — real buys enabled\\.`
    );
  });

  bot.command('paperstats', async ctx => {
    const stats = testMode.getPaperStats();
    if (stats.totalOpportunities === 0) {
      await ctx.reply('📭 No paper trades yet. Enable test mode with /testmode on, then watch some collections.');
      return;
    }
    await ctx.replyWithMarkdownV2(formatPaperStats(stats));
  });

  bot.command('papertrades', async ctx => {
    const trades = testMode.getRecentPaperTrades(8);
    if (trades.length === 0) {
      await ctx.reply('📭 No paper trades yet.');
      return;
    }

    const lines = trades.map((t, i) => {
      const icon = t.wouldHaveSucceeded ? '✅' : '❌';
      const gas = t.simulatedGasUsed ? ` | gas: ${Number(t.simulatedGasUsed).toLocaleString()}` : '';
      const reason = t.rejectionReason ? `\n   ⚠️ ${t.rejectionReason}` : '';
      return `${i + 1}. ${icon} ${t.listing.collectionName} #${t.listing.tokenId} @ ${t.listing.priceEth.toFixed(4)} ETH${gas}${reason}`;
    });

    await ctx.reply(['🧪 Recent Paper Trades:', '', ...lines].join('\n'));
  });

  // ── Filter Commands ───────────────────────────────────────────────────────────

  bot.command('filters', async ctx => {
    const slug = ctx.message.text.split(' ')[1];
    if (!slug) {
      await ctx.reply('Usage: /filters <slug>');
      return;
    }
    const col = snipeEngine.getCollections().find(c => c.slug === slug);
    if (!col) {
      await ctx.reply(`❌ "${slug}" not in watchlist. Add it with /watch first.`);
      return;
    }

    const lines = filterEngine.summarize(col);
    await ctx.reply([`🔍 Filters for ${col.name}:`, '', ...lines].join('\n'));
  });

  bot.command('trait', async ctx => {
    const parts = ctx.message.text.split(' ').slice(1);
    // /trait add <slug> <type> <value>
    // /trait remove <slug> <type> <value>
    // /trait logic <slug> AND|OR
    // /trait clear <slug>
    const [action, slug, ...rest] = parts;

    if (!action || !slug) {
      await ctx.reply(
        'Usage:\n' +
        '  /trait add <slug> <type> <value>\n' +
        '  /trait remove <slug> <type> <value>\n' +
        '  /trait logic <slug> AND|OR\n' +
        '  /trait clear <slug>'
      );
      return;
    }

    const col = snipeEngine.getCollections().find(c => c.slug === slug);
    if (!col) {
      await ctx.reply(`❌ "${slug}" not in watchlist.`);
      return;
    }

    switch (action) {
      case 'add': {
        if (rest.length < 2) {
          await ctx.reply('Usage: /trait add <slug> <traitType> <value>');
          return;
        }
        const [traitType, ...valueParts] = rest;
        const value = valueParts.join(' ');
        col.traits = [...(col.traits ?? []), { traitType, value }];
        snipeEngine.updateCollection(col);
        await ctx.reply(`✅ Added trait: ${traitType} = ${value}\nCollection now has ${col.traits.length} trait filter(s).`);
        break;
      }
      case 'remove': {
        if (rest.length < 2) {
          await ctx.reply('Usage: /trait remove <slug> <traitType> <value>');
          return;
        }
        const [traitType, ...valueParts] = rest;
        const value = valueParts.join(' ');
        const before = col.traits?.length ?? 0;
        col.traits = (col.traits ?? []).filter(
          t => !(t.traitType === traitType && t.value === value)
        );
        snipeEngine.updateCollection(col);
        await ctx.reply(before > (col.traits?.length ?? 0)
          ? `✅ Removed trait: ${traitType} = ${value}`
          : `❌ Trait not found: ${traitType} = ${value}`);
        break;
      }
      case 'logic': {
        const logic = rest[0]?.toUpperCase();
        if (logic !== 'AND' && logic !== 'OR') {
          await ctx.reply('Usage: /trait logic <slug> AND|OR');
          return;
        }
        col.traitLogic = logic;
        snipeEngine.updateCollection(col);
        await ctx.reply(`✅ Trait logic set to ${logic}\n${logic === 'AND' ? 'All traits must match.' : 'Any single trait match is enough.'}`);
        break;
      }
      case 'clear': {
        col.traits = [];
        snipeEngine.updateCollection(col);
        await ctx.reply(`✅ All trait filters cleared for ${col.name}`);
        break;
      }
      default:
        await ctx.reply(`Unknown action: ${action}`);
    }
  });

  bot.command('rarity', async ctx => {
    const [, slug, rankStr] = ctx.message.text.split(' ');
    if (!slug) {
      await ctx.reply('Usage: /rarity <slug> <maxRank|off>');
      return;
    }
    const col = snipeEngine.getCollections().find(c => c.slug === slug);
    if (!col) {
      await ctx.reply(`❌ "${slug}" not in watchlist.`);
      return;
    }

    if (rankStr === 'off' || !rankStr) {
      col.minRarityRank = undefined;
      snipeEngine.updateCollection(col);
      await ctx.reply(`✅ Rarity filter removed for ${col.name}`);
      return;
    }

    const rank = parseInt(rankStr);
    if (isNaN(rank) || rank < 1) {
      await ctx.reply('❌ Invalid rank. Use a positive number like: /rarity boredapeyachtclub 500');
      return;
    }

    col.minRarityRank = rank;
    snipeEngine.updateCollection(col);
    await ctx.reply(`✅ Rarity filter set: only snipe top #${rank} for ${col.name}`);
  });

  bot.command('floordiscount', async ctx => {
    const [, slug, pctStr] = ctx.message.text.split(' ');
    if (!slug) {
      await ctx.reply('Usage: /floordiscount <slug> <pct|off>\nExample: /floordiscount boredapeyachtclub 10');
      return;
    }
    const col = snipeEngine.getCollections().find(c => c.slug === slug);
    if (!col) {
      await ctx.reply(`❌ "${slug}" not in watchlist.`);
      return;
    }

    if (pctStr === 'off' || !pctStr) {
      col.floorDiscountPct = undefined;
      snipeEngine.updateCollection(col);
      await ctx.reply(`✅ Floor discount filter removed for ${col.name}`);
      return;
    }

    const pct = parseFloat(pctStr);
    if (isNaN(pct) || pct <= 0 || pct >= 100) {
      await ctx.reply('❌ Invalid percentage. Use a number between 1–99.');
      return;
    }

    col.floorDiscountPct = pct;
    filterEngine.invalidateFloorCache(slug);
    snipeEngine.updateCollection(col);
    await ctx.reply(`✅ Floor discount set: only snipe ${col.name} if price is ≥${pct}% below floor`);
  });

  bot.command('filtertest', async ctx => {
    const slug = ctx.message.text.split(' ')[1];
    if (!slug) {
      await ctx.reply('Usage: /filtertest <slug>\nSimulates your current filters against recent OpenSea history.');
      return;
    }

    const col = snipeEngine.getCollections().find(c => c.slug === slug);
    if (!col) {
      await ctx.reply(`❌ "${slug}" not in watchlist.`);
      return;
    }

    const loading = await ctx.reply(`🔍 Testing filters for ${col.name}...`);

    try {
      // Fetch recent listings from OpenSea to simulate against
      const floor = await filterEngine.fetchFloor(slug);
      const filters = filterEngine.summarize(col);

      let summary = [
        `🧪 Filter Preview: ${col.name}`,
        '',
        'Active filters:',
        ...filters.map(f => `  ${f}`),
      ];

      if (floor) {
        summary.push('', `📊 Current floor: ${floor.floorPriceEth} ETH`);

        if (col.floorDiscountPct) {
          const targetPrice = floor.floorPriceEth * (1 - col.floorDiscountPct / 100);
          summary.push(`🎯 Would snipe if price ≤ ${targetPrice.toFixed(4)} ETH (${col.floorDiscountPct}% below floor)`);
        }
        if (col.maxFloorMultiple) {
          const ceiling = floor.floorPriceEth * col.maxFloorMultiple;
          summary.push(`✖️ Max price from floor: ${ceiling.toFixed(4)} ETH`);
        }
      }

      summary.push('', '_Enable test mode (/testmode on) to see live dry-run results._');

      await ctx.telegram.deleteMessage(ctx.chat.id, loading.message_id);
      await ctx.replyWithMarkdownV2(summary.join('\n').replace(/[.!]/g, '\\$&'));
    } catch (err) {
      await ctx.telegram.deleteMessage(ctx.chat.id, loading.message_id);
      await ctx.reply(`❌ Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // ── Alert Commands ────────────────────────────────────────────────────────────
    const s = alertManager.getSettings();
    await ctx.reply([
      '🔔 Alert Settings',
      '',
      `🔊 Sound: ${s.soundEnabled ? 'ON (hot always rings)' : 'OFF'}`,
      `🔴 Hot threshold: ≥${s.hotThresholdPct}% below max`,
      `🟡 Good threshold: ≥${s.goodThresholdPct}% below max`,
      `⏱️ Cooldown: ${s.cooldownMs / 1000}s per collection`,
      `😤 Missed snipe tracking: ${s.missedSnipeTracking ? 'ON' : 'OFF'}`,
      `📅 Daily digest: ${s.digestHour}:00 UTC`,
      '',
      'Change with:',
      '  /alertset sound on|off',
      '  /alertset hot <pct>',
      '  /alertset good <pct>',
      '  /alertset cooldown <seconds>',
      '  /alertset digest <hour-utc>',
    ].join('\n'));
  });

  bot.command('alertset', async ctx => {
    const [, key, val] = ctx.message.text.split(' ');
    if (!key || !val) {
      await ctx.reply('Usage: /alertset <key> <value>\nSee /alerts for options.');
      return;
    }

    switch (key) {
      case 'sound':
        alertManager.updateSettings({ soundEnabled: val === 'on' });
        await ctx.reply(`🔊 Sound ${val === 'on' ? 'enabled' : 'disabled'}`);
        break;
      case 'hot':
        alertManager.updateSettings({ hotThresholdPct: parseFloat(val) });
        await ctx.reply(`🔴 Hot threshold set to ≥${val}% below max`);
        break;
      case 'good':
        alertManager.updateSettings({ goodThresholdPct: parseFloat(val) });
        await ctx.reply(`🟡 Good threshold set to ≥${val}% below max`);
        break;
      case 'cooldown':
        alertManager.updateSettings({ cooldownMs: parseInt(val) * 1000 });
        await ctx.reply(`⏱️ Cooldown set to ${val}s per collection`);
        break;
      case 'digest':
        alertManager.updateSettings({ digestHour: parseInt(val) });
        await ctx.reply(`📅 Digest hour set to ${val}:00 UTC`);
        break;
      default:
        await ctx.reply(`Unknown key: ${key}. See /alerts for options.`);
    }
  });

  bot.command('missed', async ctx => {
    const misses = alertManager.getMissedSnipes(8);
    if (misses.length === 0) {
      await ctx.reply('✅ No missed snipes recorded yet.');
      return;
    }
    const lines = misses.map((m, i) => {
      const reasonEmoji: Record<string, string> = {
        outbid: '⚡', too_slow: '⏱️', cancelled: '🚫', expired: '⌛',
      };
      return `${i + 1}. ${reasonEmoji[m.reason] ?? '❓'} ${m.listing.collectionName} #${m.listing.tokenId} @ ${m.listing.priceEth.toFixed(4)} ETH — ${m.reason}`;
    });
    await ctx.reply(['😤 Missed Snipes:', '', ...lines].join('\n'));
  });

  bot.command('digest', async ctx => {
    const digest = alertManager.buildDigest();
    await ctx.replyWithMarkdownV2(formatDigest(digest));
  });

  // ── Engine Events → Telegram ─────────────────────────────────────────────────

  // Scored target (replaces old 'target' event)
  snipeEngine.on('scoredTarget', async (scored: ScoredTarget) => {
    const chatIds = await getAuthorizedChats();
    const msg = formatScoredAlert(scored);
    const opts = alertManager.getTelegramOptions(scored.priority);

    const buttons = config.sniper.notifyOnly
      ? [[{ text: '🛒 Buy Now', callback_data: `buy:${scored.listing.orderHash}` }]]
      : undefined;

    for (const chatId of chatIds) {
      try {
        await bot.telegram.sendMessage(chatId, msg, {
          parse_mode: 'MarkdownV2',
          disable_notification: opts.disable_notification,
          reply_markup: buttons ? { inline_keyboard: buttons } : undefined,
        });

        if (scored.listing.imageUrl) {
          await bot.telegram.sendPhoto(chatId, scored.listing.imageUrl, {
            caption: `${scored.listing.collectionName} #${scored.listing.tokenId} — ${scored.listing.priceEth.toFixed(4)} ETH`,
            disable_notification: opts.disable_notification,
          }).catch(() => {});
        }
      } catch (err) {
        console.error('[Bot] Alert send failed:', err);
      }
    }
  });

  snipeEngine.on('dryRun', async (result: DryRunResult) => {
    const chatIds = await getAuthorizedChats();
    const msg = formatDryRun(result);
    for (const chatId of chatIds) {
      await bot.telegram.sendMessage(chatId, msg, { parse_mode: 'MarkdownV2' }).catch(() => {});
    }
  });

  snipeEngine.on('snipeResult', async (result: SnipeResult) => {
    const chatIds = await getAuthorizedChats();
    const msg = formatSnipeResult(result);
    // Successful snipes always ring
    const silent = !(result as SpeedSnipeResult).success;
    for (const chatId of chatIds) {
      await bot.telegram.sendMessage(chatId, msg, {
        parse_mode: 'MarkdownV2',
        disable_notification: silent,
      }).catch(() => {});
    }
  });

  snipeEngine.on('missedSnipe', async (missed: MissedSnipe) => {
    const chatIds = await getAuthorizedChats();
    const msg = formatMissedSnipe(missed);
    for (const chatId of chatIds) {
      await bot.telegram.sendMessage(chatId, msg, {
        parse_mode: 'MarkdownV2',
        disable_notification: true, // missed snipes are silent
      }).catch(() => {});
    }
  });

  snipeEngine.on('digest', async (digest: DigestData) => {
    const chatIds = await getAuthorizedChats();
    const msg = formatDigest(digest);
    for (const chatId of chatIds) {
      await bot.telegram.sendMessage(chatId, msg, { parse_mode: 'MarkdownV2' }).catch(() => {});
    }
  });

  // ── Inline Buy Button ─────────────────────────────────────────────────────────

  bot.on('callback_query', async ctx => {
    const data = (ctx.callbackQuery as { data?: string }).data;
    if (!data?.startsWith('buy:')) return;
    await ctx.answerCbQuery('⏳ Processing buy...');
    await ctx.reply('⚡ Manual buy triggered. Make sure NOTIFY_ONLY=false in your .env to enable auto-execution.');
  });

  return bot;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function getAuthorizedChats(): Promise<number[]> {
  return config.telegram.allowedUserIds;
}
