# Sky — Private Lightweight Cross-Platform Messaging App (PWA)

**Status:** Ready for user approval  
**Date:** 2026-12-27  
**Working Name:** Sky

---

## 1. Intent & Why

A private, calm, ultra-smooth texting app built mainly for **two people (the user and their partner)**, with **optional friend chats**. It needs to feel discreet ("hidden" via a lock screen and a changeable icon/disguise), stay fast and light on **low-end devices**, look clean in a **light sky blue** theme, and stay **synced across Android, iPhone, and Windows** with minimal setup.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- Ultra-lightweight, snappy 60fps messaging experience even on older/low-end phones (tiny download, low RAM/CPU/battery, slow mobile data).
- Works immediately on **Android, iPhone (iOS), and Windows** via one link — installable to Home Screen / taskbar as a Progressive Web App (PWA), no app stores or Mac required.
- **Simultaneous multi-device sync:** Phone and Windows PC stay linked and receive messages, photos, voice notes, sent copies, and read states independently and in sync.
- **Discreet access:** passcode/PIN lock with auto-lock, instant privacy curtain when switching apps/tabs, discreet notifications, and **changeable app icon / disguise label**.
- **Light sky blue** visual identity (airy, minimal, high-contrast, easy on the eyes).
- **Private & gated by default:** end-to-end encrypted (E2EE) messages using built-in Web Crypto, zero phone number or email required, signup gated by a private **server access code**, no ads or trackers.
- Support for **1-to-1 chat** (partner pinned first) and **optional small friend chats**.
- Lightweight compressed photos and short voice notes.

### Non-Goals (v1)
- Disappearing / auto-expiring messages (explicitly excluded by the user).
- Public social features (discovery, public search, feeds, stories, bots, channels).
- Voice/video calling or live screen sharing.
- Large group chats (100+ members), sticker packs, or animated themes.
- Full cloud plaintext history sync (relay only stores short-lived encrypted per-device queues and ref-counted encrypted media blobs until each active device fetches them).
- Native Android/iOS app store binaries (explicitly skipped in favor of Option 1 PWA).

### Anti-Goals (would count as failure even if it technically works)
- Bloated JS bundle, heavy lag, stuttery scrolling, or high battery/RAM usage on low-end phones.
- Server ever being able to read plaintext messages, photos, or voice notes.
- Signup access code ever embedded in frontend code or bypassable without rate-limiting.
- Custom/homegrown cryptography instead of standard Web Crypto primitives.
- Any deceptive spyware, stealth surveillance, or OS-security bypass behavior (this is strictly a consensual private chat app intentionally installed by its users).

---

## 3. Decisions From the User

- **Audience:** Mainly the user and their partner; friends optional.
- **Meaning of "hidden":** Locked app + changeable icon.
- **Platforms:** Android, iPhone (iOS), and Windows.
- **Performance:** Low-end friendly, yet smooth.
- **Theme:** Light sky blue.
- **Chat features:** Lightweight E2EE text + compressed photos/voice notes. **No disappearing messages.**
- **Multi-device:** Keep Android, iPhone, and Windows **in sync simultaneously**.
- **Relay access:** Private signup gated by the user's configured access code (set locally via server environment config — never embedded in client code; **note:** because a 4-digit code is short, strict rate-limiting + lockout is enforced, and a longer code is recommended if exposed publicly).
- **Approach chosen:** **Option 1 — Ultra-light Web App / PWA**.

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Outcome |
|---|---|---|---|
| **1. Ultra-light Web App / PWA** | Preact + TypeScript + Vite frontend + lightweight Node/WebSocket/SQLite relay | Works instantly on Android, iPhone, and Windows with one link; smallest download & lowest RAM; built/tested fully with installed Node tools. *Catch:* After installing to a phone's home screen, the OS locks that shortcut's icon (tab icon/title swaps live; changing the installed phone icon uses a preset disguised install link). | **Selected by user** |
| **2. React Native (Expo) + Web/Windows** | Uses Node tools, cloud iOS builds, web/PWA on Windows | True post-install icon swapping on Android/iOS. *Catch:* Heavier app on very low-end Android phones and extra mobile build/sideload steps. | Rejected |
| **3. Flutter (Android, iOS, Windows)** | Native Dart binaries for all 3 platforms | Best raw native smoothness & icon swapping. *Catch:* Flutter/Android SDKs missing on this PC; iOS `.ipa` still requires macOS or cloud CI. | Rejected |

---

## 5. Constraints & Environment Realities

- **Installed on this Windows PC:** `git`, `node`, `npm`, `pnpm`, `python`, `dotnet`. Everything needed to build, run, and test Option 1 is already present.
- **HTTPS requirement:** PWAs, Service Workers, Web Crypto (`crypto.subtle`), Microphone recording, and Web Push **require HTTPS** (or `localhost` during local testing). For phone access over the internet, the server must be hosted behind HTTPS with a **persistent disk** (for SQLite, encrypted media blobs, and VAPID keys) — e.g., VPS with TLS, Fly.io with volume, or Railway with volume.
- **PWA icon limitation (cannot be bypassed by any website):**
  - Inside the app / browser tab / Windows window, the **favicon, `<title>`, and header branding** swap live immediately.
  - On **Android & iOS home screens**, the OS freezes the installed shortcut's icon at install time. To change it later, the user opens a preset disguise install URL (served with its own dynamic Web App Manifest icon & name), deletes the old shortcut, and adds the new one.
- **iOS Safari PWA quirks:**
  - Web Push requires iOS 16.4+ *and* adding the app to the Home Screen first.
  - Audio recording format varies (`audio/mp4` on Safari vs `audio/webm;codecs=opus` on Chrome/Edge) — client must feature-detect and play both.
  - Separate Home Screen shortcuts on some iOS versions may have isolated storage — pairing the new shortcut as a linked device (or restoring from the encrypted backup code) preserves access cleanly.
- **Screenshot blocking:** Browsers cannot block OS screenshots like Android `FLAG_SECURE`; the app mitigates casual shoulder-surfing via an instant focus-loss privacy curtain and auto-lock.

---

## 6. Architecture & Technical Design *(choices marked "My call" can be adjusted during review)*

### 6.1 Stack & Single-Origin Deployment *(my call)*
- **`client/`**: **Preact + TypeScript + Vite** (no bloated UI framework, system font stack, plain modern CSS variables). Target initial bundle **< 50 KB gzipped** for instant loads on low-end hardware.
- **`server/`**: **Node.js + TypeScript + `ws` (WebSocket) + SQLite** serving **both** the built static PWA and the encrypted relay API from a **single origin** (no CORS complexity, simple deployment, consistent manifest/WebPush binding).
- **Service Worker:** Caches the app shell for instant offline opens and handles discreet Web Push notifications.

### 6.2 Private Access Gate & Accounts
- **Gated signup:** Creating a new user account requires submitting the server's private `ACCESS_CODE` (configured via environment variable / gitignored `.env`, stored hashed with salted comparison in memory on server startup, compared in constant time, **never** shipped in client JS or committed to git).
- **Brute-force protection *(my call)*:** Strict rate-limiting on account registration and code checks (e.g., max 5 failed attempts per IP per 15 minutes + global cooldown backoff). *Note: 4-digit codes are easy to guess without rate-limiting; if hosted on a public URL, upgrading `ACCESS_CODE` to a longer passphrase is recommended.*
- **No phone number or email.** Each user gets a random opaque user ID, editable display name, and identity keypair generated locally.

### 6.3 Simultaneous Multi-Device Sync & Backup
- **Device IDs *(my call)*:** Each browser/install (Android phone, iPhone, Windows PC) registers as its own **device** under the user's account (`userId` + `deviceId` + device ECDSA auth key + device ECDH key).
- **Linking another device:** From an already logged-in device (*Settings → Link Device*), the user generates a short-lived **device pairing code/QR** (plus sets their passphrase). The new device joins the same `userId`, receives the account's public metadata/contacts list (and optional encrypted text history export), and is registered with the relay.
- **Per-device encrypted delivery:**
  - Outgoing messages are encrypted and fanned out to **every active device** of the recipient(s) **plus the sender's own other active devices** (self-sync) so sent messages, replies, reactions, and read states appear everywhere seamlessly.
  - The relay stores **per-device encrypted delivery queues**. A ciphertext envelope is deleted once **that specific device** acknowledges receipt (or after a safety TTL of 30 days for stale offline devices).
  - Encrypted media blobs use **reference counting** across target `deviceId`s: each blob stays on disk until all intended active devices download/acknowledge it (or after a 30-day safety TTL).
  - Users can **unlink/revoke** old or lost devices (or old shortcut installs) anytime from *Settings → Linked Devices*, immediately stopping future message fan-out and clearing that device's pending queue.
- **Encrypted Backup Code *(my call)*:** Passphrase-protected export containing account identity, contacts, and optionally local text history (media excluded from single-string backups to keep exports small).

### 6.4 End-to-End Encryption *(my call)*
- Uses **built-in browser Web Crypto API (`crypto.subtle`)** — zero heavy crypto libraries, fast hardware-accelerated execution on low-end devices, and audited standard algorithms:
  - Per-device keypair: **ECDH P-256** (universal cross-browser support including older low-end Android WebView and iOS Safari).
  - Key derivation: **HKDF-SHA256** deriving per-device-pair shared keys (static pairwise ECDH for v1 reliability and clean multi-device support; Double Ratchet forward secrecy noted as a potential future v2 upgrade).
  - Message & media encryption: **AES-256-GCM** with a fresh random 96-bit IV per message/blob.
  - Media fan-out efficiency: One fresh random symmetric AES-256-GCM key encrypts the photo/voice blob **once**, and only that small wrapped key + SHA-256 hash is encrypted per target device inside the message envelope (no duplicate uploads).
  - Request auth: **ECDSA P-256** per-device signing key authenticates WebSocket sessions and REST requests (so no one can impersonate a device or drain another device's queue).
  - **Safety Number / Verification Code:** Deterministic short fingerprint of both users' identity keys so the user and their partner can verify there is no interception.
  - **Encrypted Local Vault (IndexedDB):** Message bodies and private keys stored encrypted at rest using a local vault key wrapped by the user's PIN (**PBKDF2-SHA256**, salted). Locking the app clears decrypted keys from memory immediately.

### 6.5 Small Group Chats & Invite Lifecycle *(my call)*
- **Small groups:** Designed for close circles (up to **10 members**). Text uses pairwise per-device encryption; media uploads once with wrapped keys per recipient device.
- **Roles:** Group creator can invite or remove members. **New members** only receive new messages sent after joining. **Removed members** are excluded from future recipient device lists immediately (cryptographically locked out of new messages).
- **Invites:** Server-tracked **single-use invite codes** (expire after 24h by default, revocable). Redeeming an invite opens an **accept/decline** request before creating the chat.
- **Blocking:** Users can remove/block contacts at the **relay level**, preventing blocked users from queuing ciphertext or triggering `"New update"` Web Push pings.

### 6.6 Locking & Discretion
- **App Lock:** 4–8 digit PIN or passphrase verified strictly on-device.
- **Auto-Lock:** Configurable (`Immediately`, `30 sec`, `1 min`, `5 min`, `Manual`), reacting to `visibilitychange` (switching apps/tabs/screen off) and inactivity timeout.
- **Instant Privacy Curtain:** Immediately covers chats with a calm sky-blue neutral screen when the window/tab loses focus or goes to background.
- **Optional Disguise Lock View *(my call, off by default)*:** Toggle between the clean sky-blue PIN pad and a working minimalist **Calculator** or **Notes** screen where typing the PIN unlocks the chats.
- **Changeable Icon & Name (PWA approach):** 6 preset neutral icons/labels: **Sky Cloud** (default), **Notes**, **Calculator**, **Weather**, **Calendar**, **Minimal Dot**.
  - Changing inside *Settings → Icon & Disguise* swaps the browser **favicon, page title, and in-app icon** live.
  - Shows a clean **"Install with this icon"** action pointing to the matching dynamic manifest route (e.g., `/?icon=notes` → `/manifest-notes.webmanifest` with matching icon PNGs & neutral `name`/`short_name`) so users can install or swap their Home Screen shortcut icon cleanly.
- **Discreet Notifications:** Optional **Web Push (VAPID)** per device built directly into the Node server (no Firebase or paid Apple account needed). Default notification text hides sender and message body (e.g., `"New update"`), toggleable per user.

### 6.7 Low-End Performance & Smoothness Design
- **Flat, crisp light sky blue CSS:** Solid surfaces and 1px hairline borders — avoid heavy real-time `backdrop-filter: blur` on scrolling areas, zero heavy web fonts, zero large JS animation libraries.
- **Smooth scrolling:** `content-visibility: auto`, minimal DOM nodes per message bubble, GPU-composited `transform`/`opacity` transitions honoring `prefers-reduced-motion`.
- **Low-data media:** Photos resized/compressed client-side via `<canvas>` (max 1280px, ~75% quality WebP/JPEG) before encryption; short mono voice notes (`MediaRecorder`, capped at 2 minutes, feature-detecting Opus/WebM vs MP4/AAC for iOS Safari). Media downloads & decrypts **on tap** to save data and RAM.
- **Offline-first queue:** Messages appear immediately with subtle "sending" state, save encrypted to IndexedDB, and flush automatically when online with backoff.

### 6.8 Light Sky Blue Theme *(palette: my call)*
- Background: `#F4FAFF` (soft cloud white)
- Surface / Cards / Incoming bubble: `#FFFFFF` with `#D6E9F8` 1px border
- Secondary tinted surface: `#E5F3FD`
- Primary accent: `#2F9CE4` (accessible sky blue)
- Outgoing bubble: `#CBEBFF` (soft sky tint)
- Primary text: `#123047` (deep slate navy — high WCAG AA contrast)
- Secondary / timestamps: `#58758C`
- Optional shades in Settings: *Clear Sky* (default), *Morning Mist*, *Deep Breeze* (all within the light sky blue family).

### 6.9 Core Screens (Minimal)
1. **Setup / Join:** Enter private server access code + display name → set PIN → pick icon preset (default Sky Cloud) → share invite code or link an existing device (or restore backup).
2. **Lock Screen:** Clean sky-blue PIN pad (or optional Calculator/Notes disguise pad).
3. **Chats Home:** Pinned partner chat at top, optional friend/group chats below, pending invite requests badge, subtle lock button, "+" add/invite button, settings gear.
4. **Chat Screen:** Smooth message list, reply preview, quick emoji reactions, text composer + photo/mic buttons, header with subtle safety-number / group members modal.
5. **Settings:** Light sky blue shade picker, Icon & Disguise switcher (live tab + install-shortcut link), Lock / Auto-Lock / Disguise pad, Notification privacy & Web Push toggle, **Linked Devices** (pair/revoke), Blocked Contacts, Storage cleanup, Encrypted Backup / Restore.

---

## 7. Calls Made by Me (Quick Checklist for Review)

- **Stack:** Preact + TypeScript + Vite (`client/`) and Node.js + TypeScript + `ws` + SQLite (`server/`), single-origin deployment.
- **Encryption:** Built-in Web Crypto API — static pairwise ECDH P-256 + HKDF-SHA256 + AES-256-GCM (random IV per message) + ECDSA P-256 device auth + safety-number verification. (Double Ratchet forward secrecy deferred to potential v2.)
- **Groups:** Up to ~10 members, creator manages membership, new members see future messages only, removed members cryptographically excluded from future sends.
- **Invites & Abuse Protection:** Single-use 24h revocable invite codes, accept/decline chat prompt, relay-level blocklist, strict signup rate-limiting around `ACCESS_CODE`.
- **Queue Safety TTL:** Per-device encrypted envelopes and ref-counted media blobs auto-prune after 30 days if a device stays permanently offline.
- **Local Vault & Disguise:** PBKDF2-SHA256 PIN-wrapped IndexedDB vault, optional Calculator/Notes disguise pad (off by default), default `"New update"` discreet Web Push notifications.

---

## 8. What's Left to the Builder

- Exact npm package versions (minimal deps: `preact`, `vite`, `ws`, SQLite driver, `web-push`, tiny SVG QR helper, `vitest`).
- SVG/PNG icon assets for the 6 preset disguises (192x192, 512x512, maskable, favicon).
- Exact SQLite table schema, WebSocket event envelopes, and retry/backoff timings.
- Payload size caps (e.g., max encrypted media size ~5 MB), rate-limit windows, and periodic cleanup interval.
- Unit & integration tests covering WebCrypto E2EE & media key wrapping, multi-device fan-out/self-sync/ack/ref-count cleanup, access-code rate limiting, PIN vault lock/unlock, offline queue replay, and group membership removal.
- `.env.example`, `Dockerfile`, and clear HTTPS deployment instructions (with persistent volume notes).

---

## 9. High-Level Rollout Order

1. **Scaffold:** Initialize `client/` (Preact + Vite + TS) and `server/` (Node + TS + `ws` + SQLite), plus `.env.example`.
2. **Relay Server:** Gated `ACCESS_CODE` registration with rate-limiting, multi-device ECDSA auth, device pairing/revocation, expiring invites + accept/decline + blocklist, per-device encrypted queues, ref-counted encrypted media blobs, dynamic disguise manifests, optional Web Push (VAPID), and tests.
3. **Crypto & Vault:** Web Crypto E2EE module (ECDH P-256 + HKDF + AES-256-GCM + media wrapping + ECDSA auth + safety number), PIN-locked encrypted IndexedDB vault, backup/restore code, and tests.
4. **UI (Light Sky Blue PWA):** Setup/join, lock screen (+ optional disguise pad), chats home, smooth chat screen (replies, reactions, typing/read states, offline queue), settings (linked devices, blocking, themes, backup), and privacy curtain.
5. **Media & Icons:** Client-side image compression, cross-browser voice note recording/playback, 6 icon/disguise presets + dynamic manifest install flow, Service Worker caching.
6. **Verify & Polish:** Production build size check (< 50 KB core JS target), browser testing across mobile & desktop viewports, light/disguise/lock flows, and live multi-device sync test across simulated phone + Windows clients.
