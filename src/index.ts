import 'dotenv/config';
import { createBot } from './bot.js';
import { createDashboard } from './dashboard.js';
import { db } from './db.js';
import { config } from './config.js';

async function main() {
  console.log('🚀 Starting NFT Sniper Bot...');

  // Start dashboard server
  if (config.dashboard.enabled) {
    const dashboard = createDashboard();
    dashboard.start();
  }

  const bot = createBot();

  function shutdown(signal: string) {
    console.log(`\n👋 Shutting down (${signal})...`);
    bot.stop(signal);
    db.close();
    process.exit(0);
  }

  process.once('SIGINT',  () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  process.on('unhandledRejection', (reason) => {
    console.error('[Fatal] Unhandled rejection:', reason);
  });

  await bot.launch();
  console.log('✅ Bot running. Open Telegram and send /start');
}

main().catch(err => {
  console.error('💥 Fatal error:', err);
  process.exit(1);
});
