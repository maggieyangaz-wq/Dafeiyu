# Dafeiyu remote control: deploy your own relay

Remote control lets Dafeiyu on your phone (iPhone web app, Android app) use the DSH engine on your Windows computer. Phone and computer talk through a **relay**: a small program (a Worker) in your own Cloudflare account. Both sides connect out to it, so you need no public IP and no router changes.

Dafeiyu **does not ship with a relay address**. Everyone deploys their own. This takes about 10 minutes and is free.

---

## 1. What you need

- A Cloudflare account (free): <https://dash.cloudflare.com/sign-up>
- A GitHub account (free): the one-click deploy copies the relay code into your GitHub so you can update it later
- The first time you use Workers, Cloudflare asks you to pick a `workers.dev` subdomain (for example `fishy`). Your relay address then looks like `https://dafeiyu-remote.fishy.workers.dev`

## 2. One-click deploy (recommended)

1. Open:

   <https://deploy.workers.cloudflare.com/?url=https://github.com/maggieyangaz-wq/Dafeiyu/tree/main/remote>

2. Sign in to Cloudflare and connect your GitHub account when asked.
3. On the deploy page:
   - **Project / Worker name**: keep `dafeiyu-remote` (it becomes part of the address).
   - **REGISTER_KEY**: make up a long key (20+ characters) that is hard to guess. **Write it down.** Dafeiyu on your computer asks for it once. Only computers that know it can register with your relay.
   - You don't need to fill in `APP_ORIGINS` here: without it the relay only allows the Android app. To use it from your own copy of the Dafeiyu web app on an iPhone, after deploying open **Workers & Pages → dafeiyu-remote → Settings → Variables and Secrets** and add a text variable named `APP_ORIGINS` with the value `https://your-web-app-address,https://localhost` (comma-separated; the second one is the Android app).
4. Click **Deploy** and wait a minute or two.

## 3. Find and check the relay address

1. In the Cloudflare dashboard open **Workers & Pages → dafeiyu-remote** and copy the address, like `https://dafeiyu-remote.your-subdomain.workers.dev`.
2. Open `your-relay-address/_dfy/health` in a browser. You should see something like:

   ```json
   { "ok": true, "protocol": 1, "appAllowed": null }
   ```

## 4. Turn on remote control on the computer

1. Open Dafeiyu on the computer → **Settings → Remote control**.
2. Enter the **relay address** and the **registration key** (your REGISTER_KEY).
3. Click **Connect and turn on**. It should say "Connected to the relay".
4. In **Settings → General**, turn on "Keep running when the window is closed" so Dafeiyu stays in the system tray and your phone can always reach it. You can also turn on "Start in the background when I sign in".

## 5. Add your phone

1. On the computer: **Settings → Remote control → Add a phone**. It shows a QR code and an 8-character pairing code (valid for 5 minutes, works once).
2. On the phone: open Dafeiyu → switch to **DSH engine** in the sidebar → **Scan to pair**, and take a photo of the QR code.
   - Scan inside Dafeiyu, not with the system camera.
   - You can also choose "Enter pairing code" and type the relay address and code.
3. The computer asks you to confirm. If it is your phone, click **Allow**.
4. The phone now shows the computer's status. If DSH is not running you can tap "Start DSH" (start DSH on the computer once first; the phone reuses that API key and workspace).

A phone can pair with several computers (add the phone on each computer as above) and controls one at a time: tap "Add a computer" on the phone's DSH engine page to pair another, and tap the computer name at the top of the workbench to switch. A computer can also add several phones.

---

## Cost and limits

- Cloudflare's free plan includes 100,000 requests a day and a free Durable Objects allowance, far more than one person uses.
- The DSH workbench pages and conversation data pass through the relay. The relay only forwards; it does not store conversations.
- As with any site behind Cloudflare, traffic is decrypted inside Cloudflare's network before it is forwarded.

## Security

- The **registration key** is only used to register computers. Knowing your relay address is not enough to register one.
- A phone must scan a fresh QR code (or enter the pairing code) **and** you must click Allow on the computer.
- Remove a phone any time in **Settings → Remote control**; its open connections close immediately. Phones unused for 30 days are removed automatically.
- When remote control is off, Dafeiyu is closed, or the computer is off, phones cannot reach it.
- Remote control gives the phone the same power as DSH on the computer: it can read and change files in the workspace and run commands. Pair only your own phones.

## Troubleshooting

**"This address is not a Dafeiyu relay"**: check the address (it must start with `https://`) and open `relay-address/_dfy/health` in a browser.

**"The registration key is wrong"** or **"This relay has no registration key"**: in **Workers & Pages → dafeiyu-remote → Settings → Variables and Secrets**, set a secret named `REGISTER_KEY`, then connect with it. Computers that already registered keep working.

**The phone says the relay does not allow this Dafeiyu**: edit (or add) the text variable `APP_ORIGINS` in **Variables and Secrets**, add the address the phone shows and keep `https://localhost` (comma-separated), save and try again.

**The phone always says the computer is offline**: make sure the computer is on and awake, Dafeiyu is running (the tray is fine), and **Settings → Remote control** says "Connected to the relay".

**`workers.dev` is blocked or unreliable on my network**: add a custom domain to the Worker (**dafeiyu-remote → Settings → Domains & Routes**). Then on the computer, click "Delete this computer from the relay" in **Settings → Remote control**, turn it on again with the new address, and pair your phones again.

**Do I need to update the relay?** Usually not. If Dafeiyu's release notes say the relay needs an update, deploy again with the same button, or sync the new code into the GitHub repository Cloudflare created for you.

## Deploy from the command line

Needs Node.js 20 or newer.

```bash
git clone https://github.com/maggieyangaz-wq/Dafeiyu.git
cd Dafeiyu/remote
npx wrangler login
npx wrangler deploy
npx wrangler secret put REGISTER_KEY
```

`wrangler deploy` prints the relay address at the end. Then continue with step 4.
