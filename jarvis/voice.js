'use strict';
/* Voce in tempo reale (Gemini Live) e sfera animata. */

const LIVE_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
let live = null; // sessione attiva

function setState(state, hint) {
  document.body.dataset.state = state;
  $('#status').textContent = { off: 'OFFLINE', connecting: 'COLLEGAMENTO', listening: 'IN ASCOLTO', speaking: 'PARLO', working: 'AL LAVORO' }[state];
  $('#hint').textContent = hint || (state === 'off' ? 'Tocca la sfera per parlare' : 'Tocca la sfera per chiudere');
}

function b64(bytes) { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); }

// Dal microfono (frequenza dell'iPad) a PCM 16 bit, 16 kHz.
function to16k(input, rate) {
  const ratio = rate / 16000, out = new Int16Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio), z = Math.min(input.length, Math.max(a + 1, Math.floor((i + 1) * ratio)));
    let sum = 0; for (let j = a; j < z; j++) sum += input[j];
    out[i] = Math.max(-1, Math.min(1, sum / (z - a))) * 32767;
  }
  return out;
}

async function startVoice() {
  if (live) return;
  if (!db.settings.key) { toast('Inserisci prima la chiave Gemini.'); goTab('settings'); return; }
  if (!navigator.mediaDevices?.getUserMedia) { toast('Microfono non disponibile: serve Safari con indirizzo https.'); return; }
  const s = live = { sources: new Set(), playAt: 0, handle: null, retries: 0, ready: false, level: 0, lines: {} };
  setState('connecting');
  try {
    // L'audio va creato subito dopo il tocco, altrimenti Safari lo blocca.
    s.ctx = new AudioContext();
    s.ctx.resume();
    s.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (live !== s) return release(s);
    await s.ctx.audioWorklet.addModule('mic-worklet.js');
    if (live !== s) return release(s);
    s.meter = s.ctx.createAnalyser(); s.meter.fftSize = 256;
    s.out = s.ctx.createGain(); s.out.connect(s.meter); s.out.connect(s.ctx.destination);
    const mic = s.ctx.createMediaStreamSource(s.stream);
    s.node = new AudioWorkletNode(s.ctx, 'mic');
    const mute = s.ctx.createGain(); mute.gain.value = 0;
    mic.connect(s.node); s.node.connect(mute); mute.connect(s.ctx.destination);
    s.node.port.onmessage = ({ data }) => {
      let peak = 0; for (const v of data) peak = Math.max(peak, Math.abs(v));
      s.level = peak;
      if (!s.ready || s.ws.readyState !== 1 || s.ws.bufferedAmount > 1e6) return;
      send(s, { realtimeInput: { audio: { data: b64(new Uint8Array(to16k(data, s.ctx.sampleRate).buffer)), mimeType: 'audio/pcm;rate=16000' } } });
    };
    navigator.wakeLock?.request('screen').then(l => { if (live === s) s.lock = l; else l.release(); }).catch(() => {});
    connect(s);
  } catch (e) {
    if (live === s) stopVoice(e.name === 'NotAllowedError' ? 'Microfono negato: abilitalo nelle impostazioni di Safari.' : 'Non riesco ad avviare l\'audio: ' + e.message);
    else release(s);
  }
}

const send = (s, msg) => { if (s.ws?.readyState === 1) s.ws.send(JSON.stringify(msg)); };

function connect(s) {
  s.ready = false;
  const ws = s.ws = new WebSocket(`${LIVE_URL}?key=${encodeURIComponent(db.settings.key)}`);
  ws.binaryType = 'arraybuffer';
  const timer = setTimeout(() => { if (!s.ready) ws.close(); }, 15000);
  ws.onopen = () => send(s, { setup: {
    model: 'models/' + db.settings.liveModel.trim(),
    generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: db.settings.voice } } } },
    systemInstruction: { parts: [{ text: systemPrompt() }] },
    tools: [{ functionDeclarations: TOOLS }],
    inputAudioTranscription: {}, outputAudioTranscription: {},
    sessionResumption: s.handle ? { handle: s.handle } : {},
    contextWindowCompression: { slidingWindow: {} },
  } });
  // Messaggi gestiti in ordine di arrivo.
  ws.onmessage = ev => {
    if (live !== s || s.ws !== ws) return;
    try { handle(s, JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data))); }
    catch (e) { console.error(e); }
  };
  ws.onclose = ev => {
    clearTimeout(timer);
    if (live !== s || s.ws !== ws) return;
    const wasReady = s.ready; s.ready = false;
    if ((wasReady || s.retries) && s.retries < 3) { s.retries++; setState('connecting'); setTimeout(() => { if (live === s) connect(s); }, 700 * s.retries); }
    else stopVoice(`Collegamento chiuso${ev.reason ? ': ' + ev.reason : '. Controlla chiave, modello e rete.'}`);
  };
}

function handle(s, m) {
  if (m.setupComplete) { s.ready = true; s.retries = 0; setState('listening'); if (attachment) tellAttachment(); }
  if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) s.handle = m.sessionResumptionUpdate.newHandle;
  if (m.goAway) { const old = s.ws; s.ws = null; old.onclose = null; old.close(); connect(s); return; }
  const c = m.serverContent;
  if (c) {
    if (c.interrupted) silence(s);
    for (const p of c.modelTurn?.parts || []) if (p.inlineData?.data) play(s, p.inlineData.data);
    if (c.inputTranscription?.text) line(s, 'me', c.inputTranscription.text);
    if (c.outputTranscription?.text) line(s, 'jarvis', c.outputTranscription.text);
    if (c.turnComplete || c.interrupted) s.lines = {};
  }
  if (m.toolCall) runCalls(s, m.toolCall.functionCalls || []);
  if (m.toolCallCancellation) (s.cancelled ||= new Set(), m.toolCallCancellation.ids?.forEach(i => s.cancelled.add(i)));
}

async function runCalls(s, calls) {
  setState('working');
  const functionResponses = [];
  for (const c of calls) {
    if (s.cancelled?.has(c.id)) continue;
    functionResponses.push({ id: c.id, name: c.name, response: await runTool(c.name, c.args) });
  }
  if (live !== s) return;
  send(s, { toolResponse: { functionResponses: functionResponses.filter(r => !s.cancelled?.has(r.id)) } });
  setState('listening');
}

function line(s, who, text) {
  if (!s.lines[who]) s.lines[who] = caption(who, '');
  s.lines[who].textContent += text;
  $('#captions').scrollTop = $('#captions').scrollHeight;
}

function play(s, data) {
  const bin = atob(data), n = bin.length >> 1;
  if (!n) return;
  const buf = s.ctx.createBuffer(1, n, 24000), ch = buf.getChannelData(0);
  for (let i = 0; i < n; i++) { let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); if (v > 32767) v -= 65536; ch[i] = v / 32768; }
  const src = s.ctx.createBufferSource();
  src.buffer = buf; src.connect(s.out);
  s.playAt = Math.max(s.playAt, s.ctx.currentTime + .05);
  src.start(s.playAt); s.playAt += buf.duration;
  s.sources.add(src); setState('speaking');
  src.onended = () => { s.sources.delete(src); if (live === s && !s.sources.size && s.ready) setState('listening'); };
}

function silence(s) { for (const src of s.sources) { src.onended = null; try { src.stop(); } catch { /* già fermo */ } } s.sources.clear(); s.playAt = 0; if (s.ready) setState('listening'); }

function release(s) {
  if (s.ws) { s.ws.onclose = null; s.ws.close(); }
  if (s.node) s.node.port.onmessage = null;
  s.stream?.getTracks().forEach(t => t.stop());
  silence({ ...s, ready: false });
  s.lock?.release().catch(() => {});
  if (s.ctx && s.ctx.state !== 'closed') s.ctx.close().catch(() => {});
}

function stopVoice(reason) {
  const s = live; if (!s) return;
  live = null; release(s); setState('off');
  if (reason) caption('sys', reason);
}

function tellAttachment() {
  if (live?.ready) send(live, { realtimeInput: { text: `[Ho caricato il file «${attachment.name}». Per leggerlo usa analizza_file. Conferma in poche parole.]` } });
}
window.onAttachment = tellAttachment;
window.sendToVoice = text => { if (!live?.ready) return false; silence(live); send(live, { realtimeInput: { text } }); return true; };

$('#orb').onclick = () => (live ? stopVoice() : startVoice());
// iPadOS sospende il microfono quando si cambia app: chiudiamo in modo pulito.
document.addEventListener('visibilitychange', () => { if (document.hidden && live) stopVoice('Voce in pausa: sei uscito da Jarvis. Tocca la sfera per riprendere.'); });

/* ---------- Sfera ---------- */
const canvas = $('#orb-canvas'), g = canvas.getContext('2d');
canvas.width = canvas.height = 600;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
let smooth = 0;
function draw(ms) {
  requestAnimationFrame(draw);
  if (document.hidden || !canvas.offsetParent) return;
  const state = document.body.dataset.state, t = calm ? 0 : ms / 1000;
  let level = 0;
  if (live?.meter && state === 'speaking') {
    const d = new Uint8Array(live.meter.fftSize); live.meter.getByteTimeDomainData(d);
    for (const v of d) level = Math.max(level, Math.abs(v - 128) / 128);
  } else if (live && state === 'listening') level = live.level;
  smooth += (Math.min(1, level * 1.6) - smooth) * .2;
  const hue = { off: 205, connecting: 45, listening: 192, speaking: 175, working: 265 }[state] || 192;
  const sat = state === 'off' ? 45 : 100, color = (l, a) => `hsla(${hue},${sat}%,${l}%,${a})`;
  g.clearRect(0, 0, 600, 600); g.save(); g.translate(300, 300);
  const r = 90 + smooth * 55 + Math.sin(t * 1.6) * 4;
  const glow = g.createRadialGradient(0, 0, 10, 0, 0, 290);
  glow.addColorStop(0, color(80, .9)); glow.addColorStop(r / 290, color(55, .5)); glow.addColorStop(1, color(40, 0));
  g.fillStyle = glow; g.beginPath(); g.arc(0, 0, 290, 0, 7); g.fill();
  g.lineCap = 'round';
  const speed = state === 'working' || state === 'connecting' ? 2.4 : .5;
  [[150, 5, 3, .55], [190, 2, 5, -.35], [228, 8, 2, .2]].forEach(([rad, w, n, v], i) => {
    g.strokeStyle = color(68, .75 - i * .15); g.lineWidth = w;
    for (let k = 0; k < n; k++) { const a = t * v * speed * 2 + k * 6.283 / n + i; g.beginPath(); g.arc(0, 0, rad + smooth * 30, a, a + 3.6 / n); g.stroke(); }
  });
  g.strokeStyle = color(75, .9); g.lineWidth = 3; g.beginPath();
  for (let k = 0; k <= 120; k++) {
    const a = k / 120 * 6.283, wob = Math.sin(a * 8 + t * 5) * smooth * 28 + Math.sin(a * 3 - t * 2) * 3, rr = r + 22 + wob;
    g[k ? 'lineTo' : 'moveTo'](Math.cos(a) * rr, Math.sin(a) * rr);
  }
  g.stroke();
  g.fillStyle = color(92, .95); g.beginPath(); g.arc(0, 0, 42 + smooth * 26, 0, 7); g.fill();
  g.restore();
}
setState('off'); requestAnimationFrame(draw);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
