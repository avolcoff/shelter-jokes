/* =====================================================
   בדיחות מקלט – p2p.js
   WebRTC peer-to-peer local sync.
   Works over LAN (shared WiFi / mobile hotspot) with
   ZERO internet connectivity required.

   FLOW
   ────
   Host:   createOffer()      → shows QR A to joiner
   Joiner: processOffer(A)    → shows QR B to host
   Host:   processAnswer(B)   → data channel opens ✅
   (repeat for each additional joiner)

   TOPOLOGY: Star – host ↔ each peer.
   Host relays messages so all peers see each other.

   REQUIRES
   ────────
   • Both devices on the same LAN (local WiFi or hotspot)
   • qrcode.js loaded in index.html (for QR generation)
   ===================================================== */

'use strict';

// ── Config ─────────────────────────────────────────────
const P2P_CHANNEL  = 'jokes';
const ICE_TIMEOUT  = 12000; // ms to wait for ICE gathering
const MAX_PEERS    = 8;

// Essential SDP attributes – everything else is stripped to shrink QR size
const SDP_KEEP_ATTRS = new Set([
  'ice-ufrag', 'ice-pwd', 'fingerprint', 'setup',
  'mid', 'sctp-port', 'max-message-size', 'candidate',
]);

// ══════════════════════════════════════════════════════
// P2PSyncManager
// ══════════════════════════════════════════════════════
class P2PSyncManager {
  /**
   * @param {object} callbacks
   *   onJoke(joke)                  – called when a peer sends a joke
   *   onVote(jokeId, delta)         – called when a peer sends a vote change
   *   onPeerConnected(id, isHost)   – peer joined
   *   onPeerDisconnected(id)        – peer left
   *   getLocalJokes()               – returns current joke array
   *   getMyVotes()                  – returns Set of voted jokeIds
   */
  constructor(callbacks = {}) {
    this._cb       = callbacks;
    this._peers    = new Map();  // peerId → { pc, channel }
    this._pending  = new Map();  // peerId → RTCPeerConnection (awaiting answer)
    this._isHost   = false;
  }

  get peerCount()   { return this._peers.size; }
  get connectedIds(){ return [...this._peers.keys()]; }

  // ── HOST: create offer ───────────────────────────────
  async createOffer() {
    if (this._peers.size >= MAX_PEERS) throw new Error('Max peers reached');

    this._isHost    = true;
    const peerId    = _uid();
    const pc        = _makePeerConnection();
    const channel   = pc.createDataChannel(P2P_CHANNEL, { ordered: true });

    // Wire the channel NOW (before ICE gathering) so it's ready when connection opens
    this._wireChannel(channel, peerId, true);
    this._pending.set(peerId, pc);

    const localDesc = await _gatherICE(pc, () =>
      pc.createOffer().then((o) => pc.setLocalDescription(o))
    );

    return { peerId, code: _encodeDesc(localDesc) };
  }

  // ── JOINER: process host offer, return answer code ───
  async processOffer(code) {
    const remoteDesc = _decodeDesc(code);
    const peerId     = _uid();
    const pc         = _makePeerConnection();

    // Joiner receives the data channel from the host
    pc.ondatachannel = (e) => this._wireChannel(e.channel, peerId, false);

    await pc.setRemoteDescription(remoteDesc);

    const localDesc = await _gatherICE(pc, () =>
      pc.createAnswer().then((a) => pc.setLocalDescription(a))
    );

    this._peers.set(peerId, { pc, channel: null });
    return { peerId, code: _encodeDesc(localDesc) };
  }

  // ── HOST: finalize connection with joiner's answer ───
  async processAnswer(peerId, code) {
    const pc = this._pending.get(peerId);
    if (!pc) throw new Error(`No pending peer: ${peerId}`);

    const remoteDesc = _decodeDesc(code);
    await pc.setRemoteDescription(remoteDesc);
    this._pending.delete(peerId);
    // Channel will open and trigger _wireChannel's onopen
  }

  // ── Broadcast helpers (called by app.js) ─────────────
  broadcastJoke(joke) {
    this._send({ type: 'joke', data: joke });
  }

  broadcastVote(jokeId, delta) {
    this._send({ type: 'vote', jokeId, delta });
  }

  _send(msg) {
    const json = JSON.stringify(msg);
    this._peers.forEach(({ channel }) => {
      if (channel?.readyState === 'open') channel.send(json);
    });
  }

  // ── Relay: host re-broadcasts to all other peers ─────
  _relay(msg, fromPeerId) {
    if (!this._isHost) return;
    const json = JSON.stringify(msg);
    this._peers.forEach(({ channel }, id) => {
      if (id !== fromPeerId && channel?.readyState === 'open') channel.send(json);
    });
  }

  // ── Data channel wiring ───────────────────────────────
  _wireChannel(channel, peerId, isHostSide) {
    // Update peer map with channel reference
    this._peers.set(peerId, {
      ...(this._peers.get(peerId) || {}),
      channel,
    });

    channel.onopen = () => {
      console.info(`[P2P] ✅ Channel open with peer ${peerId}`);
      this._cb.onPeerConnected?.(peerId, this._isHost);

      // Send initial state to the new peer
      const jokes = this._cb.getLocalJokes?.() || [];
      const votes = [...(this._cb.getMyVotes?.() || new Set())];
      channel.send(JSON.stringify({ type: 'init', jokes, votes }));
    };

    channel.onclose = () => {
      console.info(`[P2P] ❌ Channel closed: peer ${peerId}`);
      this._peers.delete(peerId);
      this._cb.onPeerDisconnected?.(peerId);
    };

    channel.onerror = (e) => {
      console.warn('[P2P] Channel error:', e);
    };

    channel.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      this._handleMessage(msg, peerId);
    };
  }

  // ── Incoming message handler ──────────────────────────
  _handleMessage(msg, fromPeerId) {
    switch (msg.type) {
      case 'init':
        // Peer sent their current state on connect
        (msg.jokes || []).forEach((j) => this._cb.onJoke?.(j));
        // Note: we don't import their votes – votes are per-device
        break;

      case 'joke':
        this._cb.onJoke?.(msg.data);
        this._relay(msg, fromPeerId); // host relays to other peers
        break;

      case 'vote':
        this._cb.onVote?.(msg.jokeId, msg.delta);
        this._relay(msg, fromPeerId);
        break;

      default:
        console.warn('[P2P] Unknown message type:', msg.type);
    }
  }

  // ── Teardown ──────────────────────────────────────────
  disconnect() {
    this._peers.forEach(({ pc, channel }) => {
      try { channel?.close(); } catch {}
      try { pc?.close();      } catch {}
    });
    this._peers.clear();
    this._pending.clear();
  }
}

// ══════════════════════════════════════════════════════
// QR CODE GENERATION  (requires qrcode.js CDN lib)
// ══════════════════════════════════════════════════════

/**
 * Render a QR code into a <canvas> element.
 * @param {string} code  – the base64url string to encode
 * @param {HTMLCanvasElement} canvas
 */
function renderQR(code, canvas) {
  if (typeof QRCode === 'undefined') {
    console.error('[QR] qrcode.js not loaded');
    return;
  }
  // Clear any previous render
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // QRCode.toCanvas is the simpler API; use instance API for more control
  try {
    QRCode.toCanvas(canvas, code, {
      width:            Math.min(canvas.width, 280),
      margin:           2,
      errorCorrectionLevel: 'L', // L = lowest = most data capacity
      color: { dark: '#1e40af', light: '#ffffff' },
    }, (err) => {
      if (err) console.error('[QR] render error:', err);
    });
  } catch {
    // Fallback: use QRCode instance
    canvas.innerHTML = '';
    new QRCode(canvas, {
      text:   code,
      width:  280,
      height: 280,
      colorDark:  '#1e40af',
      colorLight: '#ffffff',
      correctLevel: QRCode.CorrectLevel.L,
    });
  }
}

// ══════════════════════════════════════════════════════
// QR CODE SCANNING  (BarcodeDetector API, then manual)
// ══════════════════════════════════════════════════════

/**
 * Open camera and scan a QR code.
 * Returns the decoded text string.
 * @param {HTMLVideoElement} videoEl
 * @returns {Promise<string>}
 */
async function scanQR(videoEl) {
  if (!('BarcodeDetector' in window)) {
    throw new Error('BarcodeDetector not supported – use manual input');
  }

  const detector = new BarcodeDetector({ formats: ['qr_code'] });
  const stream   = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'environment', width: 640, height: 480 },
  });
  videoEl.srcObject = stream;
  await videoEl.play();

  return new Promise((resolve, reject) => {
    const MAX_TIME  = 30000; // 30 s timeout
    const INTERVAL  = 250;   // scan every 250 ms
    const deadline  = Date.now() + MAX_TIME;
    let   scanning  = true;

    const stop = () => {
      scanning = false;
      stream.getTracks().forEach((t) => t.stop());
      videoEl.srcObject = null;
    };

    const tick = async () => {
      if (!scanning) return;
      if (Date.now() > deadline) {
        stop();
        reject(new Error('QR scan timeout'));
        return;
      }

      try {
        const barcodes = await detector.detect(videoEl);
        if (barcodes.length > 0) {
          stop();
          resolve(barcodes[0].rawValue);
          return;
        }
      } catch {}

      setTimeout(tick, INTERVAL);
    };

    setTimeout(tick, INTERVAL);
  });
}

// ══════════════════════════════════════════════════════
// PRIVATE HELPERS
// ══════════════════════════════════════════════════════

function _makePeerConnection() {
  return new RTCPeerConnection({
    // No STUN/TURN – rely on LAN (host) candidates only.
    // Both devices MUST be on the same network.
    iceServers: [],
    iceTransportPolicy: 'all',
  });
}

async function _gatherICE(pc, startFn) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ICE gathering timeout')), ICE_TIMEOUT);

    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        resolve(pc.localDescription);
      }
    };

    // Also handle the traditional null-candidate signal
    pc.onicecandidate = (e) => {
      if (e.candidate === null) {
        clearTimeout(timer);
        resolve(pc.localDescription);
      }
    };

    startFn().catch(reject);
  });
}

/**
 * Strip non-essential SDP fields to keep QR code small.
 * A data-channel-only SDP compresses from ~1.8 KB to ~500 bytes.
 */
function _stripSDP(sdp) {
  const keepLine = new Set(['v', 'o', 's', 't', 'c', 'm']);

  return sdp.split(/\r?\n/).filter((line) => {
    if (!line) return false;
    const field = line[0];
    if (keepLine.has(field)) return true;
    if (field === 'a') {
      const attr = line.slice(2).split(':')[0];
      return SDP_KEEP_ATTRS.has(attr);
    }
    return false;
  }).join('\r\n') + '\r\n';
}

function _encodeDesc(desc) {
  const obj  = { t: desc.type === 'offer' ? 'o' : 'a', s: _stripSDP(desc.sdp) };
  const json = JSON.stringify(obj);
  return btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

function _decodeDesc(code) {
  const padded  = code.replace(/-/g, '+').replace(/_/g, '/');
  const pad     = (4 - padded.length % 4) % 4;
  const obj     = JSON.parse(atob(padded + '='.repeat(pad)));
  return { type: obj.t === 'o' ? 'offer' : 'answer', sdp: obj.s };
}

function _uid() {
  return Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

// ══════════════════════════════════════════════════════
// EXPORTS (accessed by app.js as globals)
// ══════════════════════════════════════════════════════
window.P2PSyncManager = P2PSyncManager;
window.renderQR       = renderQR;
window.scanQR         = scanQR;
