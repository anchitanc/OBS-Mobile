'use strict';

/**
 * OBS Mobile Cam - signaling + static server.
 *
 * Runs TWO listeners from one process so both peers share the same signaling state:
 *   - HTTP  (default 3000)  -> for OBS / desktop browsers on localhost. RTCPeerConnection
 *                              works fine over plain HTTP, and localhost is a secure context.
 *   - HTTPS (default 3443)  -> for the phone. Browsers REQUIRE a secure context (HTTPS) to
 *                              grant camera access via getUserMedia, so the phone must use this.
 *
 * The HTTPS cert is self-signed and generated on first run. The phone will show a
 * "connection not private" warning the first time -> tap Advanced -> Proceed. That is expected.
 *
 * Media never touches this server. It only relays signaling messages (SDP + ICE). The actual
 * video flows peer-to-peer between the phone and OBS over your LAN.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const express = require('express');
const { WebSocketServer } = require('ws');
const selfsigned = require('selfsigned');

const HTTP_PORT = Number(process.env.HTTP_PORT) || 3000;
const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 3443;

// ---------------------------------------------------------------------------
// Self-signed certificate (cached in ./certs after first generation)
// ---------------------------------------------------------------------------
function loadOrCreateCert() {
  const certDir = path.join(__dirname, 'certs');
  const certPath = path.join(certDir, 'cert.pem');
  const keyPath = path.join(certDir, 'key.pem');

  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    return { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) };
  }

  const attrs = [{ name: 'commonName', value: 'obs-mobile-cam' }];
  const pems = selfsigned.generate(attrs, {
    days: 3650,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [{ name: 'basicConstraints', cA: true }],
  });

  fs.mkdirSync(certDir, { recursive: true });
  fs.writeFileSync(certPath, pems.cert);
  fs.writeFileSync(keyPath, pems.private);
  return { cert: pems.cert, key: pems.private };
}

// ---------------------------------------------------------------------------
// HTTP app (static files)
// ---------------------------------------------------------------------------
const app = express();
app.use(express.static(path.join(__dirname, 'public')));

const { cert, key } = loadOrCreateCert();
const httpServer = http.createServer(app);
const httpsServer = https.createServer({ cert, key }, app);

// ---------------------------------------------------------------------------
// Signaling: one sender (phone), many viewers (OBS + optional browser previews)
// ---------------------------------------------------------------------------
const wss = new WebSocketServer({ noServer: true });

function attachUpgrade(server) {
  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
}
attachUpgrade(httpServer);
attachUpgrade(httpsServer);

let sender = null;            // the phone's socket
const viewers = new Map();    // id -> viewer socket
let nextId = 1;

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

wss.on('connection', (ws) => {
  ws.id = String(nextId++);
  ws.role = null;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    switch (msg.type) {
      case 'role': {
        if (msg.role === 'sender') {
          // A new phone takes over as the single sender.
          sender = ws;
          ws.role = 'sender';
          // Tell it about viewers already waiting so it can offer to each.
          send(ws, { type: 'viewers', ids: [...viewers.keys()] });
        } else {
          ws.role = 'viewer';
          viewers.set(ws.id, ws);
          if (sender) send(sender, { type: 'viewer-joined', id: ws.id });
          else send(ws, { type: 'no-sender' });
        }
        break;
      }

      // Sender -> a specific viewer
      case 'offer':
        send(viewers.get(msg.to), { type: 'offer', sdp: msg.sdp });
        break;

      // Viewer -> sender (tag with viewer id so sender knows which peer)
      case 'answer':
        send(sender, { type: 'answer', from: ws.id, sdp: msg.sdp });
        break;

      // ICE candidates, routed by role
      case 'ice':
        if (ws.role === 'sender') {
          send(viewers.get(msg.to), { type: 'ice', candidate: msg.candidate });
        } else {
          send(sender, { type: 'ice', from: ws.id, candidate: msg.candidate });
        }
        break;
    }
  });

  ws.on('close', () => {
    if (ws.role === 'sender' && sender === ws) {
      sender = null;
      for (const v of viewers.values()) send(v, { type: 'sender-left' });
    } else if (ws.role === 'viewer') {
      viewers.delete(ws.id);
      if (sender) send(sender, { type: 'viewer-left', id: ws.id });
    }
  });
});

// ---------------------------------------------------------------------------
// Start + print connection info
// ---------------------------------------------------------------------------
function lanIps() {
  const out = [];
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces || []) {
      if (i.family === 'IPv4' && !i.internal) out.push(i.address);
    }
  }
  return out;
}

httpServer.listen(HTTP_PORT, () => {
  httpsServer.listen(HTTPS_PORT, () => {
    const ips = lanIps();
    const ip = ips[0] || 'YOUR-PC-IP';
    console.log('\n  OBS Mobile Cam is running.\n');
    console.log('  1) On your PHONE (same Wi-Fi), open in Chrome:');
    console.log(`       https://${ip}:${HTTPS_PORT}`);
    console.log('       -> accept the security warning (Advanced -> Proceed), then Start camera.\n');
    console.log('  2) In OBS, add a Browser Source with this URL:');
    console.log(`       http://localhost:${HTTP_PORT}/receiver.html\n`);
    if (ips.length > 1) {
      console.log('  Detected network addresses:', ips.join(', '));
      console.log('  (If the phone cannot connect, try another address above.)\n');
    }
  });
});
