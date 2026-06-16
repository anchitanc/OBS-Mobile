'use strict';

/**
 * Phone side. Captures the camera and streams it via WebRTC to every viewer
 * (OBS, plus any browser preview). One RTCPeerConnection per viewer.
 */

const $ = (id) => document.getElementById(id);
const preview = $('preview');
const statusEl = $('status');
const cameraSel = $('camera');
const resSel = $('resolution');
const micChk = $('mic');
const startBtn = $('start');
const stopBtn = $('stop');

// Pure-LAN: host candidates on the same subnet connect directly, no STUN/TURN
// needed and it keeps working without internet access.
const RTC_CONFIG = { iceServers: [] };

let ws = null;
let localStream = null;
let wakeLock = null;
const peers = new Map(); // viewerId -> RTCPeerConnection

function setStatus(text) { statusEl.textContent = text; }

// Secure-context guard: getUserMedia is unavailable over plain HTTP (except on
// localhost), so tell the user how to fix it instead of failing silently.
if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
  $('insecure').classList.remove('hidden');
  startBtn.disabled = true;
}

// ---------------------------------------------------------------------------
// Signaling
// ---------------------------------------------------------------------------
function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}`);

  ws.onopen = () => {
    if (localStream) ws.send(JSON.stringify({ type: 'role', role: 'sender' }));
  };

  ws.onmessage = async (ev) => {
    const msg = JSON.parse(ev.data);
    switch (msg.type) {
      case 'viewers':
        for (const id of msg.ids) offerTo(id);
        break;
      case 'viewer-joined':
        offerTo(msg.id);
        break;
      case 'answer': {
        const pc = peers.get(msg.from);
        if (pc) await pc.setRemoteDescription(msg.sdp);
        break;
      }
      case 'ice': {
        const pc = peers.get(msg.from);
        if (pc && msg.candidate) {
          try { await pc.addIceCandidate(msg.candidate); } catch (e) { /* ignore late candidate */ }
        }
        break;
      }
      case 'viewer-left':
        closePeer(msg.from);
        break;
    }
    updateStatus();
  };

  ws.onclose = () => {
    setStatus('Disconnected — reconnecting…');
    setTimeout(connectWs, 1500);
  };
}

// ---------------------------------------------------------------------------
// WebRTC per viewer
// ---------------------------------------------------------------------------
async function offerTo(viewerId) {
  closePeer(viewerId); // replace any stale connection
  const pc = new RTCPeerConnection(RTC_CONFIG);
  peers.set(viewerId, pc);

  for (const track of localStream.getTracks()) pc.addTrack(track, localStream);

  pc.onicecandidate = (e) => {
    if (e.candidate) ws.send(JSON.stringify({ type: 'ice', to: viewerId, candidate: e.candidate }));
  };
  pc.onconnectionstatechange = () => {
    if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) updateStatus();
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  ws.send(JSON.stringify({ type: 'offer', to: viewerId, sdp: pc.localDescription }));
  updateStatus();
}

function closePeer(viewerId) {
  const pc = peers.get(viewerId);
  if (pc) { pc.close(); peers.delete(viewerId); }
}

function updateStatus() {
  if (!localStream) { setStatus('Idle'); return; }
  const live = [...peers.values()].filter((pc) => pc.connectionState === 'connected').length;
  setStatus(live > 0 ? `Live — ${live} viewer(s)` : 'Streaming — waiting for OBS…');
}

// ---------------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------------
async function listCameras() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const cams = devices.filter((d) => d.kind === 'videoinput');
  cameraSel.innerHTML = '';
  cams.forEach((c, i) => {
    const opt = document.createElement('option');
    opt.value = c.deviceId;
    opt.textContent = c.label || `Camera ${i + 1}`;
    cameraSel.appendChild(opt);
  });
}

async function startCamera() {
  const [w, h] = resSel.value.split('x').map(Number);
  const constraints = {
    video: {
      width: { ideal: w },
      height: { ideal: h },
      deviceId: cameraSel.value ? { exact: cameraSel.value } : undefined,
      facingMode: cameraSel.value ? undefined : { ideal: 'environment' },
    },
    audio: micChk.checked,
  };

  localStream = await navigator.mediaDevices.getUserMedia(constraints);
  preview.srcObject = localStream;

  // Labels are only populated after permission is granted — refresh the list.
  await listCameras();

  startBtn.disabled = true;
  stopBtn.disabled = false;
  cameraSel.disabled = resSel.disabled = micChk.disabled = true;

  await requestWakeLock();

  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type: 'role', role: 'sender' }));
  }
  updateStatus();
}

function stopCamera() {
  for (const id of [...peers.keys()]) closePeer(id);
  if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; }
  preview.srcObject = null;
  releaseWakeLock();
  startBtn.disabled = false;
  stopBtn.disabled = true;
  cameraSel.disabled = resSel.disabled = micChk.disabled = false;
  setStatus('Idle');
  // Drop our sender role by reconnecting fresh.
  if (ws) ws.close();
}

// Keep the screen awake while streaming.
async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* unsupported */ }
}
function releaseWakeLock() {
  try { wakeLock?.release(); } catch {}
  wakeLock = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && localStream) requestWakeLock();
});

// ---------------------------------------------------------------------------
// Wire up
// ---------------------------------------------------------------------------
startBtn.onclick = () => startCamera().catch((e) => setStatus('Error: ' + e.message));
stopBtn.onclick = stopCamera;
cameraSel.onchange = () => { if (localStream) { stopCamera(); startCamera(); } };

listCameras().catch(() => {}); // best-effort before permission (labels fill in later)
connectWs();
