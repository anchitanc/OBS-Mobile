'use strict';

/**
 * Receiver (OBS Browser Source / desktop browser). Connects as a "viewer",
 * receives the phone's WebRTC stream, and renders it full-bleed.
 */

const remote = document.getElementById('remote');
const overlay = document.getElementById('overlay');

const RTC_CONFIG = { iceServers: [] };

let ws = null;
let pc = null;

function showOverlay(text) {
  overlay.textContent = text;
  overlay.style.display = text ? 'flex' : 'none';
}

function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}`);

  ws.onopen = () => ws.send(JSON.stringify({ type: 'role', role: 'viewer' }));

  ws.onmessage = async (ev) => {
    const msg = JSON.parse(ev.data);
    switch (msg.type) {
      case 'offer':
        await handleOffer(msg.sdp);
        break;
      case 'ice':
        if (pc && msg.candidate) {
          try { await pc.addIceCandidate(msg.candidate); } catch {}
        }
        break;
      case 'no-sender':
      case 'sender-left':
        teardown();
        showOverlay('Waiting for phone…');
        break;
    }
  };

  ws.onclose = () => {
    teardown();
    showOverlay('Reconnecting…');
    setTimeout(connectWs, 1500);
  };
}

async function handleOffer(sdp) {
  teardown();
  pc = new RTCPeerConnection(RTC_CONFIG);

  pc.ontrack = (e) => {
    remote.srcObject = e.streams[0];
    // Autoplay can be blocked in regular browsers; OBS allows it. Try anyway.
    remote.play?.().catch(() => {});
    showOverlay('');
  };
  pc.onicecandidate = (e) => {
    if (e.candidate) ws.send(JSON.stringify({ type: 'ice', candidate: e.candidate }));
  };
  pc.onconnectionstatechange = () => {
    if (['failed', 'disconnected'].includes(pc.connectionState)) showOverlay('Reconnecting…');
  };

  await pc.setRemoteDescription(sdp);
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  ws.send(JSON.stringify({ type: 'answer', sdp: pc.localDescription }));
}

function teardown() {
  if (pc) { pc.close(); pc = null; }
  remote.srcObject = null;
}

showOverlay('Waiting for phone…');
connectWs();
