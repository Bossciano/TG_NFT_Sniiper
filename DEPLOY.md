# Deploying SNPR to Oracle Cloud Free Tier

Oracle Cloud's Always Free tier gives you 2 ARM VMs that never expire and never cost anything. This guide takes you from zero to a running bot in about 20 minutes.

---

## What You'll End Up With

```
Oracle Cloud VM (ARM, 1GB RAM, Ubuntu 22.04)
├── Node.js 20 running your bot (PM2 managed)
├── Dashboard at http://your-ip:3000
├── Auto-restart on crash
└── Auto-start on server reboot
```

---

## Step 1 — Create an Oracle Cloud Account

1. Go to **cloud.oracle.com** and click **Start for free**
2. Fill in your details — you'll need a credit card for identity verification but **you will not be charged** for Always Free resources
3. Choose your **Home Region** — pick the one closest to you. You cannot change this later.
4. Complete signup and log in to the Console

> The account can take up to 10 minutes to activate.

---

## Step 2 — Create a Free VM

1. In the Oracle Console, click the **hamburger menu** (top left) → **Compute** → **Instances**
2. Click **Create instance**
3. Fill in the form:

**Name:** `snpr-bot` (or anything you like)

**Image:** Click **Change image** → select **Canonical Ubuntu** → choose **22.04** → confirm

**Shape:** Click **Change shape**
- Select **Ampere** (ARM)
- Select **VM.Standard.A1.Flex**
- Set **OCPUs: 1**, **Memory: 6 GB** (both are free within Always Free limits)
- Click **Select shape**

**SSH keys:**
- Select **Generate a key pair for me**
- Click **Save private key** — download the `.key` file now, you won't get another chance
- Also save the public key

4. Leave everything else as default
5. Click **Create**

The VM takes about 2 minutes to provision. Status will change from **Provisioning** to **Running**.

---

## Step 3 — Open Firewall Ports

By default Oracle blocks all inbound traffic. You need to open port 22 (SSH) and 3000 (dashboard).

1. In your instance details, click **Subnet** link under **Primary VNIC**
2. Click the **Default Security List**
3. Click **Add Ingress Rules** and add these two rules:

**Rule 1 — SSH (already exists, verify it's there):**
- Source CIDR: `0.0.0.0/0`
- IP Protocol: TCP
- Destination Port: `22`

**Rule 2 — Dashboard:**
- Source CIDR: `0.0.0.0/0`
- IP Protocol: TCP
- Destination Port: `3000`

4. Click **Add Ingress Rules**

> If you want to restrict dashboard access to your IP only, use your IP instead of `0.0.0.0/0` for Rule 2.

---

## Step 4 — Connect to Your VM

Find your **Public IP address** on the instance details page.

**On Mac / Linux:**

```bash
chmod 400 ~/Downloads/your-key-file.key
ssh -i ~/Downloads/your-key-file.key ubuntu@YOUR_PUBLIC_IP
```

**On Windows:**

Use PuTTY or Windows Terminal. Convert the `.key` file to `.ppk` using PuTTYgen, then connect with PuTTY.

You should see a prompt like:
```
ubuntu@snpr-bot:~$
```

---

## Step 5 — Install Node.js and PM2

```bash
# Update packages
sudo apt update && sudo apt upgrade -y

# Install Node.js 20 via NodeSource
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# Verify
node --version   # should say v20.x.x
npm --version

# Install PM2 globally
sudo npm install -g pm2
```

---

## Step 6 — Upload Your Bot

**Option A — Git (recommended):**

```bash
# On your VM
git clone https://github.com/YOUR_USERNAME/nft-sniper-bot.git
cd nft-sniper-bot
npm install
```

**Option B — SCP from your local machine:**

```bash
# Run this on your LOCAL machine, not the VM
scp -i ~/Downloads/your-key-file.key -r ./nft-sniper-bot ubuntu@YOUR_PUBLIC_IP:~/
```

Then on the VM:
```bash
cd ~/nft-sniper-bot
npm install
```

---

## Step 7 — Configure Environment

```bash
# On the VM
cd ~/nft-sniper-bot
cp .env.example .env
nano .env
```

Fill in your values. Minimum required:

```env
TELEGRAM_BOT_TOKEN=your_token_here
ALLOWED_USER_IDS=your_telegram_id
OPENSEA_API_KEY=your_opensea_key
WALLET_PRIVATE_KEY=your_wallet_private_key
ETH_RPC_URL=https://eth-mainnet.g.alchemy.com/v2/your_alchemy_key

# Keep these safe defaults to start
NOTIFY_ONLY=true
TEST_MODE=true
MAX_SNIPE_ETH=0.5
MAX_GAS_GWEI=80

# Dashboard
DASHBOARD_ENABLED=true
DASHBOARD_PORT=3000
DASHBOARD_TOKEN=pick_a_random_secret_here

# DB
DB_DIR=./data
```

Save with `Ctrl+O`, exit with `Ctrl+X`.

---

## Step 8 — Build and Start

```bash
# Build TypeScript
npm run build

# Test it runs correctly (Ctrl+C to stop after confirming it works)
npm start

# You should see:
# [DB] Opened: ./data/sniper.db
# [Dashboard] 🖥️  http://localhost:3000?token=...
# ✅ Bot running. Open Telegram and send /start
```

---

## Step 9 — Set Up PM2 for Permanent Running

```bash
# Start the bot under PM2
pm2 start dist/index.js --name snpr

# Save the process list
pm2 save

# Set PM2 to start on reboot
pm2 startup
# PM2 will print a command — copy and run it, it looks like:
# sudo env PATH=$PATH:/usr/bin pm2 startup systemd -u ubuntu --hp /home/ubuntu
```

Run the command PM2 prints, then:

```bash
# Verify it's running
pm2 status

# View live logs
pm2 logs snpr

# View last 100 lines
pm2 logs snpr --lines 100
```

---

## Step 10 — Open the Dashboard

In your browser, go to:

```
http://YOUR_PUBLIC_IP:3000/?token=your_dashboard_token
```

You should see the SNPR dashboard. It will show the live feed once you start watching collections.

---

## Step 11 — Open Telegram and Go

```
/start
/watch boredapeyachtclub 12.5
/floordiscount boredapeyachtclub 8
```

Watch the dashboard populate. Run in test mode for a few hours, check `/paperstats`, then when ready:

```
/testmode off
```

And update your `.env`:
```env
NOTIFY_ONLY=false
TEST_MODE=false
```

Then restart:
```bash
pm2 restart snpr
```

---

## Useful PM2 Commands

```bash
pm2 status              # see if bot is running
pm2 logs snpr           # live logs
pm2 restart snpr        # restart after .env changes
pm2 stop snpr           # stop the bot
pm2 start snpr          # start it again
pm2 monit               # full terminal dashboard
```

---

## Keeping Your Bot Up to Date

When you push code changes:

```bash
cd ~/nft-sniper-bot
git pull
npm install
npm run build
pm2 restart snpr
```

---

## Optional: HTTPS for the Dashboard

If you want `https://snpr.yourdomain.com` instead of `http://ip:3000`:

```bash
# Install nginx and certbot
sudo apt install -y nginx certbot python3-certbot-nginx

# Point your domain's A record to YOUR_PUBLIC_IP first, then:
sudo certbot --nginx -d snpr.yourdomain.com
```

Create `/etc/nginx/sites-available/snpr`:

```nginx
server {
    listen 443 ssl;
    server_name snpr.yourdomain.com;

    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Connection '';
        proxy_set_header Host $host;
        proxy_buffering off;
        proxy_cache off;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/snpr /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
```

---

## Troubleshooting

**Bot not responding in Telegram**
```bash
pm2 logs snpr   # check for errors
```
Common causes: wrong `TELEGRAM_BOT_TOKEN`, `ALLOWED_USER_IDS` not set to your ID.

**Dashboard not loading**
- Verify port 3000 is open in Oracle's security list (Step 3)
- Check the bot is running: `pm2 status`
- Make sure you're including `?token=` in the URL

**`npm run build` fails**
```bash
# TypeScript errors — check logs
cat /home/ubuntu/nft-sniper-bot/dist/   # if dist/ exists, build succeeded before
```

**`WALLET_PRIVATE_KEY` issues**
- Make sure there are no spaces around the `=` in `.env`
- The key should start with `0x`

**Out of memory**
```bash
free -h   # check available RAM
# The A1.Flex with 6GB should be fine — if using 1GB Micro tier, reduce Node heap:
pm2 start dist/index.js --name snpr --node-args="--max-old-space-size=512"
```

**DB errors after update**
The DB migrates automatically on startup. If you see schema errors:
```bash
# Nuclear option — wipe and restart (loses history)
rm -rf ~/nft-sniper-bot/data/
pm2 restart snpr
```

---

## Security Notes

- Your `.env` file contains your wallet private key — never share it, never commit it to git
- Use `DASHBOARD_TOKEN` — your server IP is public
- Consider restricting SSH to your home IP in Oracle's security list once set up
- Oracle Cloud VMs come with `ufw` disabled by default — the security list handles firewall rules

---

## Cost

**$0.** Oracle's Always Free tier includes:

- 4 OCPUs and 24 GB RAM total across Ampere A1 instances (you're using 1 OCPU / 6 GB)
- No time limit — these VMs run forever for free
- 200 GB block storage, 10 GB object storage
- Outbound data transfer free up to 10 TB/month

The only cost would be if you add paid resources beyond the free tier limits.
