# SNPR — NFT Sniper Bot

A production-grade Telegram bot that monitors OpenSea for newly listed NFTs and executes buys in real-time — before anyone else.

---

## What It Does

- **Streams new listings** from OpenSea's WebSocket API the instant they appear
- **Filters** by price, floor discount, rarity rank, and traits (AND/OR logic)
- **Executes buys** through Flashbots + MEV Blocker in parallel — no frontrunning
- **Alerts you on Telegram** with priority levels (🔴 Hot / 🟡 Good / 🟢 Standard)
- **Dashboard** at `localhost:3000` for live monitoring
- **Persists everything** in SQLite — survives restarts with full history

---

## Architecture

```
OpenSea Stream API (WebSocket)
        │
        ▼
  StreamListener          ← Phoenix WebSocket, subscribes per collection
        │ item_listed
        ▼
   FilterEngine           ← price / floor / rarity / trait checks
        │ pass
        ▼
  AlertManager            ← priority scoring, cooldown, digest
        │
        ├──► Telegram Alert (always)
        │
        └──► SnipeExecutor ← only if NOTIFY_ONLY=false
                  │
                  ▼
            RelayRouter     ← races Flashbots + MEV Blocker + public
                  │
                  ▼
            Seaport 1.6 fulfillOrder
                  │
                  ▼
            SQLite DB + Express Dashboard (SSE)
```

---

## Prerequisites

| Requirement | Where to get it | Cost |
|---|---|---|
| Node.js 20+ | nodejs.org | Free |
| Telegram bot token | @BotFather on Telegram | Free |
| Your Telegram user ID | @userinfobot on Telegram | Free |
| OpenSea API key | docs.opensea.io/reference/api-keys | Free |
| Alchemy RPC endpoint | alchemy.com | Free tier |
| A dedicated sniper wallet | MetaMask → create new account | Free |

---

## Quick Start

### 1. Clone and install

```bash
git clone <your-repo>
cd nft-sniper-bot
npm install
```

### 2. Configure

```bash
cp .env.example .env
```

Fill in the required values:

```env
TELEGRAM_BOT_TOKEN=7123456789:AAF...
ALLOWED_USER_IDS=123456789
OPENSEA_API_KEY=abc123...
WALLET_PRIVATE_KEY=0xabc...
ETH_RPC_URL=https://eth-mainnet.g.alchemy.com/v2/your_key
```

Start safe — leave these defaults for your first run:

```env
NOTIFY_ONLY=true
TEST_MODE=true
MAX_SNIPE_ETH=0.5
```

### 3. Run

```bash
npm run dev
```

```
[DB] Opened: ./data/sniper.db
[Dashboard] 🖥️  http://localhost:3000
✅ Bot running. Open Telegram and send /start
```

### 4. Add your first collection

```
/start
/watch boredapeyachtclub 12.5
/floordiscount boredapeyachtclub 8
/rarity boredapeyachtclub 2000
```

---

## Environment Variables

### Required

| Variable | Description |
|---|---|
| `TELEGRAM_BOT_TOKEN` | From @BotFather |
| `ALLOWED_USER_IDS` | Comma-separated Telegram user IDs |
| `OPENSEA_API_KEY` | OpenSea v2 API key |
| `WALLET_PRIVATE_KEY` | Sniper wallet private key ⚠️ |
| `ETH_RPC_URL` | Alchemy / Infura RPC endpoint |

### Sniper Behaviour

| Variable | Default | Description |
|---|---|---|
| `NOTIFY_ONLY` | `true` | Alert only, no auto-buy |
| `TEST_MODE` | `true` | Simulate txs, track paper trades |
| `MAX_SNIPE_ETH` | `0.5` | Hard ETH cap per snipe |
| `MAX_GAS_GWEI` | `80` | Skip if gas above this |
| `PRIORITY_FEE_GWEI` | `2` | EIP-1559 priority tip |

### Relay / MEV

| Variable | Default | Description |
|---|---|---|
| `RELAY_STRATEGY` | `fastest` | `fastest` / `flashbots` / `mevblocker` / `public` |
| `FLASHBOTS_AUTH_KEY` | (auto) | Optional — ephemeral key generated if blank |
| `FLASHBOTS_TARGET_BLOCKS` | `3` | Blocks to target per bundle |

### Dashboard

| Variable | Default | Description |
|---|---|---|
| `DASHBOARD_ENABLED` | `true` | Enable web UI |
| `DASHBOARD_PORT` | `3000` | Port to serve on |
| `DASHBOARD_TOKEN` | (empty) | Optional password token |

### Database

| Variable | Default | Description |
|---|---|---|
| `DB_DIR` | `./data` | SQLite DB directory |

---

## Bot Commands

### Collection Management

| Command | Description |
|---|---|
| `/watch <slug> <maxEth>` | Start watching a collection |
| `/unwatch <slug>` | Stop watching |
| `/setprice <slug> <eth>` | Update max price |
| `/list` | Show all watched collections |

### Smart Filters

| Command | Description |
|---|---|
| `/filters <slug>` | Show active filters |
| `/trait add <slug> <type> <value>` | Add a trait filter |
| `/trait remove <slug> <type> <value>` | Remove a trait filter |
| `/trait logic <slug> AND/OR` | All traits or any trait |
| `/trait clear <slug>` | Remove all traits |
| `/rarity <slug> <rank/off>` | Rarity rank filter |
| `/floordiscount <slug> <pct/off>` | Floor discount filter |
| `/filtertest <slug>` | Preview filter vs current floor |

### Engine Control

| Command | Description |
|---|---|
| `/start` | Start the snipe engine |
| `/stop` | Stop the engine |
| `/status` | Wallet balance + engine state |
| `/testmode [on/off]` | Toggle dry-run mode |
| `/relay <strategy>` | Switch relay strategy live |

### Stats & History

| Command | Description |
|---|---|
| `/stats` | Lifetime win rate, ETH spent |
| `/history` | Last 10 snipes from DB |
| `/relaystats` | Relay win counts + avg latency |
| `/paperstats` | Paper trade summary |
| `/papertrades` | Recent dry-run results |
| `/missed` | Recent missed snipes |
| `/digest` | Today's digest on demand |
| `/floor <slug>` | Current floor price |

### Alerts

| Command | Description |
|---|---|
| `/alerts` | View alert settings |
| `/alertset sound on/off` | Toggle notification sound |
| `/alertset hot <pct>` | Hot alert threshold |
| `/alertset good <pct>` | Good alert threshold |
| `/alertset cooldown <seconds>` | Min seconds between alerts per collection |
| `/alertset digest <utc-hour>` | Daily digest time (UTC) |

---

## Recommended First-Run Workflow

```
1. NOTIFY_ONLY=true, TEST_MODE=true in .env

2. npm run dev

3. In Telegram:
   /start
   /watch boredapeyachtclub 12.5
   /floordiscount boredapeyachtclub 8
   /rarity boredapeyachtclub 2000
   /trait add boredapeyachtclub Eyes Laser Eyes
   /trait logic boredapeyachtclub AND

4. Open http://localhost:3000 — watch the live feed

5. After a few hours:
   /paperstats     ← how many opportunities did you catch?
   /papertrades    ← gas estimates, any revert reasons?
   /relaystats     ← which relay performs best?

6. Go live:
   /testmode off
   Set NOTIFY_ONLY=false in .env and restart
```

---

## Smart Filters In Depth

### Floor Discount

```
/floordiscount boredapeyachtclub 10
```

Floor is fetched from OpenSea and cached for 5 minutes. Only snipes if listing is ≥10% cheaper than floor. Combined with max price this catches genuine deals, not just listings under your ceiling.

### Trait Filters

```
/trait add azuki Eyes Red
/trait add azuki Background Off White A
/trait logic azuki OR
```

`OR` — snipe any Azuki with Red Eyes **or** Off White A background.
`AND` — only snipe Azukis with **both** traits simultaneously.

### Rarity

```
/rarity clonex 500
```

Only snipe CloneX tokens ranked top 500. Rarity data from OpenSea metadata API.

---

## Priority Alert Levels

| Level | Condition | Sound |
|---|---|---|
| 🔴 Hot | ≥20% below your max price | Always rings |
| 🟡 Good | ≥10% below your max price | Rings if sound on |
| 🟢 Standard | Below max, no deep discount | Silent by default |

Tune with `/alertset hot 15` to adjust the hot threshold to 15%.

---

## Relay Strategy

In `fastest` mode all three fire simultaneously — first confirmation wins:

| Relay | Cost | Advantage |
|---|---|---|
| **Flashbots** | Free | MEV-protected bundles, pre-flight simulation |
| **MEV Blocker** | Free | Frontrun protection + MEV rebates back to you |
| **Public** | Free | Fallback via your Alchemy/Infura RPC |

Track performance with `/relaystats`.

---

## Deploying to a VPS

For 24/7 operation, any cheap VPS works (Hetzner CX11, DigitalOcean Basic — ~$4–6/mo).

```bash
# On your VPS
git clone <your-repo> && cd nft-sniper-bot
npm install && npm run build

# Install PM2
npm install -g pm2
pm2 start dist/index.js --name snpr
pm2 save
pm2 startup   # auto-restart on reboot

# View logs
pm2 logs snpr
```

Secure the dashboard:

```env
DASHBOARD_TOKEN=some_random_secret
```

Access at `http://your-server:3000/?token=some_random_secret`.

For HTTPS, proxy with nginx:

```nginx
server {
    listen 443 ssl;
    server_name snpr.yourdomain.com;
    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Connection '';
        proxy_buffering off;
    }
}
```

### Docker

```bash
cp .env.example .env   # fill in values
docker-compose up -d
docker-compose logs -f
```

---

## Project Structure

```
src/
├── index.ts          Entry point
├── config.ts         Env var loading
├── types.ts          TypeScript interfaces
│
├── bot.ts            Telegram commands + event wiring
├── engine.ts         Core snipe loop, collection state
├── executor.ts       Seaport calldata + relay routing
├── filters.ts        Filter evaluation (price/floor/rarity/traits)
├── alerts.ts         Scoring, cooldown, digest, missed snipe tracking
├── testmode.ts       Dry-run via Flashbots eth_callBundle
│
├── opensea.ts        OpenSea REST API client
├── stream.ts         OpenSea Stream WebSocket + dedup cache
│
├── relays/
│   ├── router.ts     Race coordinator, tx signing, confirmation
│   ├── flashbots.ts  Bundle submission + simulation
│   └── mevblocker.ts CoW Protocol relay
│
├── db.ts             SQLite — schema v2, migrations, all CRUD
├── formatter.ts      Telegram MarkdownV2 formatters
├── dashboard.ts      Express server — REST API + SSE
└── dashboard.html    Single-page web UI
```

---

## Security Checklist

- [ ] Dedicated sniper wallet — never your main wallet
- [ ] Fund it only with what you're willing to lose at once
- [ ] `MAX_SNIPE_ETH` set conservatively
- [ ] `MAX_GAS_GWEI` set to cap gas spike exposure
- [ ] `.env` is in `.gitignore` — never commit it
- [ ] `DASHBOARD_TOKEN` set if port is publicly exposed
- [ ] Run `TEST_MODE=true` for hours before going live
- [ ] Revoke any accidentally exposed API keys immediately

---

## License

MIT
