# OBS Mobile Cam

Use your Android phone as a webcam source for OBS — **without installing any app on the phone**.
The phone just opens a web page in Chrome. Video streams peer-to-peer over your Wi-Fi via WebRTC,
so latency is low and no internet/cloud is involved.

```
Phone Chrome ──(camera via getUserMedia)──► WebRTC over LAN ──► OBS Browser Source
        ▲                                                              ▲
        └──────── Node.js signaling server on your PC ─────────────────┘
```

## Requirements
- Node.js 18+ on the PC (tested on v22).
- Phone and PC on the **same Wi-Fi network**.
- OBS Studio.

## Run

```powershell
npm install
npm start
```

> **Note:** On the first run, a self-signed SSL certificate will be automatically generated and saved in the `./certs` folder. This is required for the HTTPS connection from your phone.

The console prints the two URLs you need, e.g.:

```
1) On your PHONE: https://<pc-ip>:3443
2) In OBS Browser Source: http://localhost:3000/receiver.html
```

### 1. Phone
1. Open the `https://<pc-ip>:3443` URL in Chrome on your phone.
2. You'll see **"Your connection is not private"** — this is expected (self-signed cert).
   Tap **Advanced → Proceed**.
3. Pick the camera / quality, then tap **Start camera** and allow camera access.

### 2. OBS
1. Add a **Browser Source**.
2. URL: `http://localhost:3000/receiver.html`
3. Set Width/Height to your canvas (e.g. 1920×1080).
4. The phone feed appears. Hit **Start Recording** when ready.

> Recording vs. streaming are separate in OBS — just use **Start Recording** to get a file for YouTube.

## Troubleshooting

- **Phone shows the page but camera won't start** → you must use the **https://** URL (port 3443),
  not http. Camera access requires a secure context.
- **OBS stays on "Waiting for phone…"** → make sure the phone says "Live" / "Streaming", and that
  both devices are on the same network (not Guest Wi-Fi / client isolation).
- **Connects but no video** → Windows Firewall may be blocking the peer-to-peer UDP. When you first
  ran `npm start` (and when OBS first opened), allow them through the firewall on **Private**
  networks. If it persists, allow `obs64.exe` and `node.exe` inbound on private networks.
- **Multiple IP addresses listed** → use the one matching your Wi-Fi (usually `192.168.x.x`).
  The `172.x` ones are often virtual adapters (Docker/WSL/VPN).
- **No audio in OBS** → enable "Control audio via OBS" on the Browser Source, and keep the phone's
  "Send microphone audio" checked. For best quality, a separate mic is recommended.

## Files
- `server.js` — HTTP (OBS) + HTTPS (phone) servers and WebSocket signaling relay.
- `public/index.html` + `sender.js` — phone capture UI.
- `public/receiver.html` + `receiver.js` — OBS Browser Source page.
- `public/style.css` — styling for both.
- `certs/` — auto-generated self-signed cert (created on first run; safe to delete to regenerate). To regenerate, simply delete the `certs/` folder and run `npm start` again.

## Notes
- No STUN/TURN is configured — direct LAN host candidates are used, which keeps it fast and offline.
  This means it works on the **same local network only** (perfect for the phone-next-to-PC setup).
- Supports multiple viewers, so you can open the receiver in a desktop browser to preview while OBS
  also receives it.
