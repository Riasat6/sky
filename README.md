# Sky

A lightweight, discreet, light-sky-blue, end-to-end encrypted messaging PWA for **Android**, **iPhone**, and **Windows**.

## Features
- **Simultaneous multi-device sync:** Link Android, iPhone, and Windows under one account — every device gets its own encrypted queue and ref-counted media delivery, and old devices can be revoked anytime.
- **End-to-end encrypted:** Built-in browser Web Crypto (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM` + `ECDSA P-256`), safety number verification, and encrypted local IndexedDB storage unlocked by your PIN.
- **Discreet & hidden:** PIN lock screen, configurable auto-lock, instant focus-loss privacy curtain, optional **Calculator** or **Notes** disguise lock pad, default `"New update"` discreet push notifications, and **6 changeable icon/label presets** (`Sky`, `Notes`, `Calculator`, `Weather`, `Calendar`, `Home`).
- **Low-end friendly:** Flat light-sky-blue UI (no heavy blurs or webfonts), tiny gzipped bundle, compressed photos (`<= 1280px`), short mono voice notes (`<= 2 min`, `<= 5 MB` encrypted), small groups (up to 10), replies, and reactions.
- **Private access gate:** Signup requires the server's `ACCESS_CODE` environment variable (rate-limited after 5 failed attempts per 15 min per IP).

## Local Start

1. Your local `.env` is already configured (and gitignored). To change your code, edit `.env`:
   ```env
   PORT=3000
   ACCESS_CODE=your-private-code
   DATA_DIR=./data
   ```
2. Build and start:
   ```bash
   npm run build
   npm start
   ```
3. Open `http://localhost:3000`.

## Running Tests & Typecheck
```bash
npm run typecheck
npm test
```

## Hosting for Android, iPhone & Windows
PWAs, Service Workers, Web Crypto, Microphone recording, and Web Push **require HTTPS** on phones.

- Deploy the included `Dockerfile` (single Node 24 container serving both the PWA and WebSocket relay) on any HTTPS host with a **persistent volume** mounted at `/data` (e.g., Fly.io, Railway, Render, or a VPS with Caddy/Nginx).
- Set `ACCESS_CODE` in the host's environment variables. **Security note:** if your URL is reachable from the public internet, change `ACCESS_CODE` from a 4-digit PIN to a longer random passphrase.
- Set `TRUST_PROXY=1` when behind a reverse proxy so IP rate-limiting sees each visitor's real IP.

## Installing & Changing the Home-Screen Icon
- **Browser tab / desktop window:** Change anytime inside *Settings → App Icon & Disguise*.
- **Phone home screen (Android / iPhone):** Because mobile operating systems freeze a PWA's home-screen icon after install, pick your preset in *Settings → App Icon & Disguise*, open its install link (e.g., `/?icon=notes` or `/?icon=calculator`), remove the old shortcut, and tap **Add to Home Screen**.
- **iOS Web Push note:** Requires iOS 16.4+ and adding the app to the Home Screen first.

## Android APK (Real Icon Swapping & Screen Privacy)
A lightweight native Android wrapper lives in `android/` (under 1 MB, zero heavy frameworks):
- **Real launcher icon swapping** (`Sky`, `Notes`, `Calc`, `Weather`, `Calendar`, `Home`) via Android `activity-alias` whenever you change the icon in *Settings → App Icon & Disguise*.
- **Screenshot & recents blocking** (`FLAG_SECURE`).
- **Reusable across servers:** Enter your Railway/HTTPS server URL on first launch (change anytime from *Settings → Local Storage → Change server URL*).

GitHub Actions (`.github/workflows/build-apk.yml`) automatically builds the APK in the cloud when `android/` or the workflow changes:
1. Open your GitHub repo → **Actions** tab → click **Build Sky Android APK**.
2. Open the latest green run → download **Sky-Android-APK** under **Artifacts**.
3. Unzip and install `app-release.apk` on your Android phone (allow "Install unknown apps" for your browser/files app).

