"use strict";
/* FIELD audio engine — everything is synthesized live with the Web Audio API.
   No samples: noise buffers are generated, the reverb impulse is generated,
   every bird, drip, bell and gust is an oscillator/noise event scheduled
   from a seeded generative process, so a scene never loops. */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, t) => a + (b - a) * t;
const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
/* Per-layer tone (0..1) -> lowpass cutoff, exponential so the knob feels even. */
const toneHz = (v) => 600 * Math.pow(19000 / 600, clamp(v));
const defaultLayerTone = (spec) => clamp(0.5 + (spec.tone ?? 0.5) * 0.5);
const defaultLayerSpace = (kind) => (kind === "pad" || kind === "drips" ? 0.75 : 0.38);

function makeNoiseBuffers(ctx) {
  const len = ctx.sampleRate * 4;
  const mk = () => { const b = ctx.createBuffer(1, len, ctx.sampleRate); return [b, b.getChannelData(0)]; };
  const [white, w] = mk(); for (let i = 0; i < len; i++) w[i] = Math.random() * 2 - 1;
  const [pink, p] = mk(); // Paul Kellet's pink noise approximation
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < len; i++) {
    const x = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + x * 0.0555179; b1 = 0.99332 * b1 + x * 0.0750759;
    b2 = 0.969 * b2 + x * 0.153852; b3 = 0.8665 * b3 + x * 0.3104856;
    b4 = 0.55 * b4 + x * 0.5329522; b5 = -0.7616 * b5 - x * 0.016898;
    p[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + x * 0.5362) * 0.11; b6 = x * 0.115926;
  }
  const [brown, br] = mk(); let last = 0;
  for (let i = 0; i < len; i++) {
    const x = Math.random() * 2 - 1;
    br[i] = (last + 0.02 * x) / 1.02; last = br[i]; br[i] *= 3.5;
  }
  return { white, pink, brown };
}

function makeImpulse(ctx, seconds, decay) {
  const rate = ctx.sampleRate, len = Math.max(1, Math.floor(rate * seconds));
  const buf = ctx.createBuffer(2, len, rate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return buf;
}

class FieldEngine {
  constructor() {
    this.ctx = null; this.score = null; this.playing = false;
    this.layers = new Map(); this.layerAnalysers = new Map();
    this.rng = mulberry32(1234); this.tickTimer = null; this.startedAt = 0;
    this.params = { volume: 0.7, density: 0.5, brightness: 0.5, space: 0.5, motion: 0.5 };
    this.onstate = null; this.onlayers = null; this.blend = 6;
  }

  _ensureCtx() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC();
    const ctx = this.ctx;
    this.buffers = makeNoiseBuffers(ctx);
    this.master = ctx.createGain(); this.master.gain.value = 0;
    this.tone = ctx.createBiquadFilter(); this.tone.type = "lowpass";
    this.tone.frequency.value = 12000; this.tone.Q.value = 0.3;
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -20; this.comp.knee.value = 22;
    this.comp.ratio.value = 5; this.comp.attack.value = 0.02; this.comp.release.value = 0.4;
    this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.82;
    this.master.connect(this.tone); this.tone.connect(this.comp);
    this.comp.connect(this.analyser); this.analyser.connect(ctx.destination);
    // Reverb bus (generated impulse) + feedback delay bus
    this.reverb = ctx.createConvolver();
    this.reverbGain = ctx.createGain(); this.reverbGain.gain.value = 0.5;
    this.reverb.connect(this.reverbGain); this.reverbGain.connect(this.master);
    this.delay = ctx.createDelay(2); this.delay.delayTime.value = 0.42;
    this.delayFb = ctx.createGain(); this.delayFb.gain.value = 0.38;
    this.delayFilter = ctx.createBiquadFilter(); this.delayFilter.type = "lowpass";
    this.delayFilter.frequency.value = 2600;
    this.delayGain = ctx.createGain(); this.delayGain.gain.value = 0.35;
    this.delay.connect(this.delayFilter); this.delayFilter.connect(this.delayFb);
    this.delayFb.connect(this.delay); this.delay.connect(this.delayGain);
    this.delayGain.connect(this.master); this.delayGain.connect(this.reverb);
    this._applySpace();
  }

  _applySpace(regenImpulse = true) {
    if (!this.ctx) return;
    const s = this.params.space;
    if (regenImpulse) {
      this.reverb.buffer = makeImpulse(this.ctx, lerp(0.8, 6.5, s), lerp(2.8, 1.6, s));
    }
    this.reverbGain.gain.setTargetAtTime(lerp(0.12, 1.0, s), this.ctx.currentTime, 0.2);
  }

  /* Load a score. While playing this is a *blend*, never a cut: layers in
     both scenes morph in place, new layers fade in (staggered), removed
     layers fade out over `transition` seconds, pinned layers are left
     completely alone. The master bus is never touched. */
  loadScore(score, opts = {}) {
    this._ensureCtx();
    const now = this.ctx.currentTime;
    const blend = this.playing && this.layers.size
      ? clamp(opts.transition ?? 6, 0, 30) : 0;
    if (blend > 0) this.blend = blend;
    this.score = score;
    this.rng = mulberry32(score.seed || 99);
    Object.assign(this.params, {
      density: score.character.density, brightness: score.character.brightness,
      space: score.character.space, motion: score.character.motion,
    });
    if (blend > 1) { // swap the reverb impulse halfway through, not abruptly
      this._applySpace(false);
      const token = score;
      setTimeout(() => { if (this.score === token) this._applySpace(true); }, blend * 450);
    } else this._applySpace(true);
    this.setBrightness(this.params.brightness);

    const incoming = new Set(score.layers.map((s) => s.kind));
    for (const L of [...this.layers.values()]) {
      if (incoming.has(L.kind) || L.pinned) continue;
      if (blend > 0) this._fadeOutLayer(L, blend); else this._removeLayer(L, false);
    }
    score.layers.forEach((spec, i) => {
      const L = this.layers.get(spec.kind);
      if (!L) { this._buildLayer(spec, blend, i); return; }
      this._cancelFade(L);
      if (L.pinned) return; // pinned: user's layer, scene must not touch it
      L.spec = spec; L.userLevel = spec.level;
      this._rampGain(L, L.muted ? 0 : spec.level, Math.max(blend, 0.2));
      const tc = Math.max(blend / 3, 0.1);
      L.toneVal = defaultLayerTone(spec);
      L.toneFilter.frequency.setTargetAtTime(toneHz(L.toneVal), now, tc);
      L.panVal = spec.pan || 0;
      if (L.panner.pan) L.panner.pan.setTargetAtTime(L.panVal, now, tc);
      if (L.kind === "pad") L.nextEvent = Math.min(L.nextEvent, now + Math.max(1.2, blend * 0.4));
    });
    this._emitLayers();
    if (this.onstate) this.onstate();
  }

  async play() {
    if (!this.score || this.playing) return;
    this._ensureCtx();
    await this.ctx.resume();
    this.playing = true; this.startedAt = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(this.ctx.currentTime);
    this.master.gain.setTargetAtTime(this.params.volume * 0.9, this.ctx.currentTime, 1.2);
    clearInterval(this.tickTimer);
    this.tickTimer = setInterval(() => this._tick(), 400);
    this._tick();
    if (this.onstate) this.onstate();
  }

  pause(fadeSeconds = 0.8) {
    if (!this.ctx) return;
    this.playing = false;
    this.master.gain.setTargetAtTime(0, this.ctx.currentTime, Math.max(0.1, fadeSeconds / 3));
    clearInterval(this.tickTimer);
    setTimeout(() => { if (!this.playing && this.ctx) this.ctx.suspend(); }, fadeSeconds * 1000 + 400);
    if (this.onstate) this.onstate();
  }

  setVolume(v) {
    this.params.volume = v;
    if (this.ctx && this.playing) this.master.gain.setTargetAtTime(v * 0.9, this.ctx.currentTime, 0.1);
  }
  setBrightness(v) {
    this.params.brightness = v;
    if (this.ctx) this.tone.frequency.setTargetAtTime(lerp(1400, 16500, Math.pow(v, 1.4)), this.ctx.currentTime, 0.15);
  }
  setDensity(v) { this.params.density = v; }
  setMotion(v) { this.params.motion = v; }
  setSpace(v) { this.params.space = v; this._applySpace(); }

  /* --- per-layer control -------------------------------------------------
     Touching any control of a layer that is fading out keeps it: the fade
     is cancelled and the layer becomes pinned, so the mix you grab is yours. */
  _keepIfFading(L) {
    if (L.fade && L.fade.dir === "out") { L.pinned = true; this._cancelFade(L); this._applyGain(L); this._emitLayers(); }
    else if (L.fade) { this._cancelFade(L); this._applyGain(L); }
  }
  setLayerLevel(kind, v) {
    const L = this.layers.get(kind); if (!L) return;
    L.userLevel = v; this._keepIfFading(L);
    if (!L.muted) L.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.15);
  }
  setMuted(kind, muted) {
    const L = this.layers.get(kind); if (!L) return;
    L.muted = muted;
    if (!muted) this._keepIfFading(L);
    this._applyGain(L, 0.2);
  }
  setLayerTone(kind, v) {
    const L = this.layers.get(kind); if (!L) return;
    this._keepIfFading(L); L.toneVal = clamp(v);
    L.toneFilter.frequency.setTargetAtTime(toneHz(L.toneVal), this.ctx.currentTime, 0.12);
  }
  setLayerActivity(kind, v) { // event rate + modulation wander for this layer
    const L = this.layers.get(kind); if (!L) return;
    this._keepIfFading(L); L.activity = Math.max(0.05, v);
  }
  setLayerSpace(kind, v) { // this layer's reverb send
    const L = this.layers.get(kind); if (!L) return;
    this._keepIfFading(L); L.spaceVal = clamp(v);
    L.wetGain.gain.setTargetAtTime(L.spaceVal * 1.2, this.ctx.currentTime, 0.15);
  }
  setLayerPan(kind, v) {
    const L = this.layers.get(kind); if (!L) return;
    this._keepIfFading(L); L.panVal = clamp(v, -1, 1);
    if (L.panner.pan) L.panner.pan.setTargetAtTime(L.panVal, this.ctx.currentTime, 0.12);
  }
  setPinned(kind, pinned, fadeSeconds = null) {
    const L = this.layers.get(kind); if (!L) return;
    L.pinned = !!pinned;
    if (pinned) { this._cancelFade(L); this._applyGain(L); }
    else if (!this.score || !this.score.layers.some((s) => s.kind === kind)) {
      const dur = fadeSeconds ?? (this.playing ? this.blend : 0);
      if (dur > 0) this._fadeOutLayer(L, dur); else this._removeLayer(L, false);
    }
    this._emitLayers();
  }
  resetLayerCharacter(kind) {
    const L = this.layers.get(kind); if (!L) return;
    this.setLayerTone(kind, defaultLayerTone(L.spec));
    this.setLayerActivity(kind, 1);
    this.setLayerSpace(kind, defaultLayerSpace(kind));
    this.setLayerPan(kind, L.spec.pan || 0);
  }
  /* Snapshot for the mixer: every layer currently sounding (score order
     first, then pinned/kept/fading extras), with its control state. */
  getLayerStates() {
    const order = new Map((this.score ? this.score.layers : []).map((s, i) => [s.kind, i]));
    return [...this.layers.values()]
      .sort((a, b) => (order.get(a.kind) ?? 99) - (order.get(b.kind) ?? 99))
      .map((L) => ({
        kind: L.kind, label: L.spec.label || L.kind, level: L.userLevel,
        muted: L.muted, pinned: L.pinned, inScore: order.has(L.kind),
        fading: !!(L.fade && L.fade.dir === "out"),
        fadingIn: !!(L.fade && L.fade.dir === "in"),
        tone: L.toneVal, activity: L.activity, space: L.spaceVal, pan: L.panVal,
      }));
  }
  _emitLayers() { if (this.onlayers) this.onlayers(); }

  /* --- gain / fade plumbing --------------------------------------------- */
  _applyGain(L, tc = 0.15) {
    L.gain.gain.setTargetAtTime(L.muted ? 0 : L.userLevel, this.ctx.currentTime, tc);
  }
  _rampGain(L, target, dur, delay = 0) {
    const p = L.gain.gain, now = this.ctx.currentTime;
    if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(now);
    else { p.cancelScheduledValues(now); p.setValueAtTime(p.value, now); }
    if (delay > 0) p.linearRampToValueAtTime(p.value, now + delay);
    p.linearRampToValueAtTime(target, now + delay + Math.max(dur, 0.05));
  }
  _cancelFade(L) {
    if (!L.fade) return;
    L.fade = null;
    const p = L.gain.gain;
    if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(this.ctx.currentTime);
    else p.cancelScheduledValues(this.ctx.currentTime);
  }
  _fadeOutLayer(L, dur) {
    L.fade = { dir: "out", until: this.ctx.currentTime + dur + 0.4 };
    this._rampGain(L, 0, dur);
  }
  _removeLayer(L, emit = true) {
    try { L.stop && L.stop(); } catch (e) { /* already stopped */ }
    for (const n of [L.input, L.toneFilter, L.gain, L.panner]) {
      try { n && n.disconnect(); } catch (e) { /* noop */ }
    }
    this.layers.delete(L.kind); this.layerAnalysers.delete(L.kind);
    if (emit) this._emitLayers();
  }

  _tick() {
    if (!this.playing || !this.ctx) return;
    const now = this.ctx.currentTime;
    for (const L of [...this.layers.values()]) {
      if (L.fade && now >= L.fade.until) {
        if (L.fade.dir === "out") { this._removeLayer(L); continue; }
        L.fade = null; this._emitLayers();
      }
      if (L.update) L.update(now);
    }
  }

  /* Layer plumbing: input -> per-layer tone -> gain -> analyser -> panner
     -> dry + reverb send (+ delay send where musical). Builders feed `input`. */
  _buildLayer(spec, fadeIn = 0, index = 0) {
    const ctx = this.ctx, builder = LAYER_BUILDERS[spec.kind];
    if (!builder) return;
    const gain = ctx.createGain(); gain.gain.value = fadeIn > 0 ? 0 : spec.level;
    const analyser = ctx.createAnalyser(); analyser.fftSize = 256;
    const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
    if (panner.pan) panner.pan.value = spec.pan || 0;
    const input = ctx.createGain();
    const toneVal = defaultLayerTone(spec), spaceVal = defaultLayerSpace(spec.kind);
    const toneFilter = this._filter("lowpass", toneHz(toneVal), 0.3);
    const wet = ctx.createGain(); wet.gain.value = spaceVal * 1.2;
    input.connect(toneFilter); toneFilter.connect(gain);
    gain.connect(analyser); analyser.connect(panner);
    panner.connect(this.master); panner.connect(wet); wet.connect(this.reverb);
    const delaySend = ctx.createGain(); delaySend.gain.value = 0;
    panner.connect(delaySend); delaySend.connect(this.delay);
    const L = {
      kind: spec.kind, spec, gain, input, panner, delaySend, toneFilter, wetGain: wet,
      userLevel: spec.level, muted: false, pinned: false, fade: null,
      toneVal, spaceVal, activity: 1, panVal: spec.pan || 0,
      rng: mulberry32((this.score.seed || 7) + spec.kind.length * 7919),
      nextEvent: ctx.currentTime + 1 + this.rng() * 4, walk: this.rng(),
    };
    builder(this, L);
    this.layers.set(spec.kind, L); this.layerAnalysers.set(spec.kind, analyser);
    if (fadeIn > 0) { // staggered entrance: the new place assembles itself
      const stagger = Math.min(3, index * fadeIn * 0.12);
      L.fade = { dir: "in", until: ctx.currentTime + stagger + fadeIn * 0.75 + 0.2 };
      this._rampGain(L, spec.level, fadeIn * 0.75, stagger);
    }
  }

  _noise(kind) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffers[kind]; src.loop = true;
    return src;
  }
  _filter(type, freq, q = 0.7) {
    const f = this.ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q; return f;
  }
  /* Random-walk helper: eases a layer value toward wandering targets. */
  _wander(L, amount = 0.08) {
    L.walk = clamp(L.walk + (L.rng() - 0.5) * 2 * amount *
      (0.4 + this.params.motion) * (L.activity ?? 1));
    return L.walk;
  }
  /* Gate for generative events: seconds until this layer fires again.
     Global density and the layer's own activity both scale the wait. */
  _gap(L, baseMin, baseMax, densityScale = 1) {
    const d = 0.25 + this.params.density * 1.5;
    return lerp(baseMin, baseMax, this.rng()) /
      (d * densityScale * Math.max(0.05, (L && L.activity) || 1));
  }
  scaleNote(degree, octave = 0) {
    const s = this.score.music.scale, root = this.score.music.root_midi;
    const oct = Math.floor(degree / s.length) + octave;
    const idx = ((degree % s.length) + s.length) % s.length;
    return midiHz(root + s[idx] + 12 * oct);
  }
}

/* ------------------------------------------------------------- layers -- */
function continuousNoise(engine, L, buffer, chain, level) {
  const src = engine._noise(buffer);
  const g = engine.ctx.createGain(); g.gain.value = level;
  let node = src;
  for (const n of chain) { node.connect(n); node = n; }
  node.connect(g); g.connect(L.input); src.start();
  const prevStop = L.stop;
  L.stop = () => { try { src.stop(); } catch (e) {} if (prevStop) prevStop(); };
  return g;
}

const LAYER_BUILDERS = {
  rain(engine, L) {
    const tone = L.spec.tone;
    const hp = engine._filter("highpass", 380), lp = engine._filter("lowpass", lerp(2600, 7500, tone));
    const body = engine._filter("bandpass", 1100, 0.4);
    continuousNoise(engine, L, "white", [hp, lp], 0.5);
    continuousNoise(engine, L, "pink", [body], 0.55);
    L.update = (now) => { // patter: tiny high bursts + slow intensity swell
      const w = engine._wander(L, 0.05);
      lp.frequency.setTargetAtTime(lerp(2200, 8200, w * 0.6 + tone * 0.4), now, 1.5);
      if (now >= L.nextEvent) {
        L.nextEvent = now + engine._gap(L, 0.06, 0.7, 2.2);
        burst(engine, L, { freq: 2600 + L.rng() * 3200, q: 2.5, dur: 0.03 + L.rng() * 0.05, level: 0.12 + L.rng() * 0.2 });
      }
    };
  },

  ocean(engine, L) {
    const lp = engine._filter("lowpass", 620, 0.4);
    const g = continuousNoise(engine, L, "brown", [lp], 0.85);
    const shimmer = engine._filter("bandpass", 900, 0.5);
    const g2 = continuousNoise(engine, L, "pink", [shimmer], 0.18);
    // two incommensurate swells -> waves that never quite repeat
    const mkLfo = (rate, depth, target) => {
      const o = engine.ctx.createOscillator(); o.frequency.value = rate;
      const s = engine.ctx.createGain(); s.gain.value = depth;
      o.connect(s); s.connect(target); o.start();
      const prev = L.stop; L.stop = () => { try { o.stop(); } catch (e) {} if (prev) prev(); };
    };
    mkLfo(0.065 * L.spec.rate, 0.34, g.gain); mkLfo(0.041, 180, lp.frequency);
    mkLfo(0.09, 0.09, g2.gain);
    L.update = (now) => { shimmer.frequency.setTargetAtTime(lerp(650, 1450, engine._wander(L, 0.04)), now, 2); };
  },

  wind(engine, L) {
    const bp = engine._filter("bandpass", 480, 1.1), lp = engine._filter("lowpass", 2400);
    const g = continuousNoise(engine, L, "pink", [bp, lp], 0.6);
    L.update = (now) => {
      const w = engine._wander(L, 0.09), gust = engine._wander({ walk: L.walk2 = L.walk2 ?? 0.5, rng: L.rng }, 0.12);
      L.walk2 = gust;
      bp.frequency.setTargetAtTime(lerp(220, 1150, w), now, 1.8);
      g.gain.setTargetAtTime(0.22 + gust * 0.75, now, 2.2);
    };
  },

  stream(engine, L) {
    const bp = engine._filter("bandpass", 820, 0.6), hp = engine._filter("highpass", 260);
    continuousNoise(engine, L, "white", [hp, bp], 0.42);
    const lp = engine._filter("lowpass", 480);
    continuousNoise(engine, L, "pink", [lp], 0.35);
    L.update = (now) => {
      bp.frequency.setTargetAtTime(lerp(560, 1350, engine._wander(L, 0.1)), now, 0.7);
      if (now >= L.nextEvent) { // bubbles: quick pitch-up sine blips
        L.nextEvent = now + engine._gap(L, 0.25, 2.4, 1.4);
        blip(engine, L, 500 + L.rng() * 700, 900 + L.rng() * 900, 0.07, 0.05);
      }
    };
  },

  leaves(engine, L) {
    const hp = engine._filter("highpass", 2800), lp = engine._filter("lowpass", 9000);
    const g = continuousNoise(engine, L, "white", [hp, lp], 0.1);
    L.update = (now) => { g.gain.setTargetAtTime(0.03 + Math.pow(engine._wander(L, 0.13), 2) * 0.34, now, 1.1); };
  },

  rumble(engine, L) {
    const lp = engine._filter("lowpass", 95);
    continuousNoise(engine, L, "brown", [lp], 0.9);
    const o = engine.ctx.createOscillator(); o.type = "sine"; o.frequency.value = 37;
    const og = engine.ctx.createGain(); og.gain.value = 0.16;
    o.connect(og); og.connect(L.input); o.start();
    const prev = L.stop; L.stop = () => { try { o.stop(); } catch (e) {} if (prev) prev(); };
    L.update = (now) => { og.gain.setTargetAtTime(0.08 + engine._wander(L, 0.06) * 0.2, now, 3); };
  },

  city(engine, L) {
    const lp = engine._filter("lowpass", 320);
    const g = continuousNoise(engine, L, "brown", [lp], 0.6);
    const hum = engine.ctx.createOscillator(); hum.type = "triangle"; hum.frequency.value = 118;
    const hg = engine.ctx.createGain(); hg.gain.value = 0.018;
    hum.connect(hg); hg.connect(L.input); hum.start();
    const prev = L.stop; L.stop = () => { try { hum.stop(); } catch (e) {} if (prev) prev(); };
    L.update = (now) => { // distant traffic surges
      g.gain.setTargetAtTime(0.3 + Math.pow(engine._wander(L, 0.07), 1.6) * 0.65, now, 2.6);
      if (now >= L.nextEvent) { // a far vehicle passes: filtered noise sweep
        L.nextEvent = now + engine._gap(L, 6, 22);
        sweep(engine, L, 22 + L.rng() * 10);
      }
    };
  },

  pad(engine, L) {
    L.delaySend.gain.value = 0.12;
    const lp = engine._filter("lowpass", lerp(700, 2400, L.spec.tone), 0.4);
    lp.connect(L.input);
    let voices = [], degree = 0;
    const playChord = (now) => {
      degree += [0, 0, 2, -2, 3, -1, 4][Math.floor(L.rng() * 7)];
      degree = Math.max(-4, Math.min(8, degree));
      const tones = [degree, degree + 2, degree + 4, degree + 6];
      const dur = engine.score.music.chord_every_s;
      const fresh = tones.map((d, i) => {
        const o1 = engine.ctx.createOscillator(); o1.type = i < 2 ? "sawtooth" : "triangle";
        o1.frequency.value = engine.scaleNote(d, i >= 2 ? 1 : 0); o1.detune.value = -6 + L.rng() * 4;
        const o2 = engine.ctx.createOscillator(); o2.type = o1.type;
        o2.frequency.value = o1.frequency.value; o2.detune.value = 7 + L.rng() * 5;
        const g = engine.ctx.createGain(); g.gain.value = 0;
        g.gain.setTargetAtTime(0.05 + (i === 0 ? 0.035 : 0), now, dur * 0.3);
        o1.connect(g); o2.connect(g); g.connect(lp); o1.start(now); o2.start(now);
        return { o1, o2, g };
      });
      for (const v of voices) {
        v.g.gain.setTargetAtTime(0, now, dur * 0.28);
        v.o1.stop(now + dur); v.o2.stop(now + dur);
      }
      voices = fresh;
      L.nextEvent = now + (dur * (0.85 + L.rng() * 0.4)) / Math.max(0.2, L.activity || 1);
    };
    L.update = (now) => {
      if (!voices.length || now >= L.nextEvent) playChord(now);
      lp.frequency.setTargetAtTime(lerp(520, 3000, engine._wander(L, 0.03) * 0.5 + L.spec.tone * 0.5), now, 4);
    };
    L.stop = () => { for (const v of voices) { try { v.o1.stop(); v.o2.stop(); } catch (e) {} } };
  },

  motes(engine, L) {
    L.delaySend.gain.value = 0.7;
    let step = 7;
    L.update = (now) => {
      if (now < L.nextEvent) return;
      L.nextEvent = now + engine._gap(L, 2.5, 11);
      step += [0, 1, -1, 2, -2, 3, -3][Math.floor(L.rng() * 7)];
      step = Math.max(3, Math.min(16, step));
      if (L.rng() < 0.28) return; // rests make it music, not a music box
      tone(engine, L, engine.scaleNote(step, 1), { dur: 2.2 + L.rng() * 2.4, level: 0.09 + L.rng() * 0.07 });
      if (L.rng() < 0.3) { // occasional harmony, a third/fifth up the scale
        setTimeout(() => engine.playing && tone(engine, L, engine.scaleNote(step + 2, 1), { dur: 2.6, level: 0.05 }), 350 + L.rng() * 600);
      }
    };
  },

  birds(engine, L) {
    L.update = (now) => {
      if (now < L.nextEvent) return;
      L.nextEvent = now + engine._gap(L, 3.5, 16);
      const syllables = 2 + Math.floor(L.rng() * 4);
      const base = 2100 + L.rng() * 1900;
      for (let i = 0; i < syllables; i++) {
        setTimeout(() => engine.playing && chirp(engine, L, base * (0.92 + L.rng() * 0.2)),
          i * (140 + L.rng() * 130));
      }
    };
  },

  insects(engine, L) {
    const o = engine.ctx.createOscillator(); o.type = "sine"; o.frequency.value = 4250;
    const tremolo = engine.ctx.createOscillator(); tremolo.frequency.value = 13.5;
    const tremGain = engine.ctx.createGain(); tremGain.gain.value = 0.03;
    const g = engine.ctx.createGain(); g.gain.value = 0.035;
    tremolo.connect(tremGain); tremGain.connect(g.gain);
    o.connect(g); g.connect(L.input); o.start(); tremolo.start();
    L.stop = () => { try { o.stop(); tremolo.stop(); } catch (e) {} };
    L.update = (now) => { // choruses swell and fall silent in waves
      const w = engine._wander(L, 0.05);
      const level = w > 0.32 ? 0.012 + (w - 0.32) * 0.09 : 0.0;
      g.gain.setTargetAtTime(level, now, 1.6);
      tremGain.gain.setTargetAtTime(level * 0.9, now, 1.6); // pulse depth tracks level
      o.frequency.setTargetAtTime(4100 + w * 500, now, 2);
    };
  },

  drips(engine, L) {
    L.update = (now) => {
      if (now < L.nextEvent) return;
      L.nextEvent = now + engine._gap(L, 1.2, 7);
      const f = 700 + L.rng() * 900;
      blip(engine, L, f, f * 0.38, 0.16, 0.16);
      if (L.rng() < 0.35) setTimeout(() => engine.playing && blip(engine, L, f * 1.1, f * 0.4, 0.13, 0.08), 220 + L.rng() * 260);
    };
  },

  chimes(engine, L) {
    L.delaySend.gain.value = 0.35;
    L.update = (now) => {
      if (now < L.nextEvent) return;
      L.nextEvent = now + engine._gap(L, 4, 18);
      bell(engine, L, engine.scaleNote(7 + Math.floor(L.rng() * 8), 2), 0.11);
      if (L.rng() < 0.4) setTimeout(() => engine.playing &&
        bell(engine, L, engine.scaleNote(7 + Math.floor(L.rng() * 8), 2), 0.07), 500 + L.rng() * 900);
    };
  },

  thunder(engine, L) {
    L.update = (now) => {
      if (now < L.nextEvent) return;
      L.nextEvent = now + engine._gap(L, 9, 34);
      rumbleBurst(engine, L, 0.7 + L.rng() * 0.5);
      if (L.rng() < 0.45) setTimeout(() => engine.playing && rumbleBurst(engine, L, 0.4), 900 + L.rng() * 1400);
    };
  },

  fire(engine, L) {
    const lp = engine._filter("lowpass", 420);
    continuousNoise(engine, L, "brown", [lp], 0.4);
    L.update = (now) => {
      if (now < L.nextEvent) return;
      L.nextEvent = now + engine._gap(L, 0.05, 1.1, 1.8);
      burst(engine, L, { freq: 900 + L.rng() * 2600, q: 1.4, dur: 0.015 + L.rng() * 0.05, level: 0.08 + Math.pow(L.rng(), 2) * 0.4 });
    };
  },
};

/* ------------------------------------------------------- event voices -- */
function envGain(engine, L, level, attack, decay) {
  const g = engine.ctx.createGain(); const now = engine.ctx.currentTime;
  g.gain.setValueAtTime(0, now);
  g.gain.linearRampToValueAtTime(level, now + attack);
  g.gain.exponentialRampToValueAtTime(0.0004, now + attack + decay);
  g.connect(L.input);
  return g;
}
/* Short filtered noise burst: rain patter, fire crackle. */
function burst(engine, L, { freq, q, dur, level }) {
  const src = engine._noise("white"); src.loop = false;
  const f = engine._filter("bandpass", freq, q);
  src.connect(f); f.connect(envGain(engine, L, level, 0.004, dur));
  src.start(); src.stop(engine.ctx.currentTime + dur + 0.1);
}
/* Pitch-gliding sine: drips (down) and stream bubbles (up). */
function blip(engine, L, from, to, dur, level) {
  const o = engine.ctx.createOscillator(); const now = engine.ctx.currentTime;
  o.frequency.setValueAtTime(from, now);
  o.frequency.exponentialRampToValueAtTime(Math.max(30, to), now + dur);
  o.connect(envGain(engine, L, level, 0.008, dur * 1.8));
  o.start(now); o.stop(now + dur * 2 + 0.1);
}
/* Soft melodic tone with a faint harmonic halo. */
function tone(engine, L, freq, { dur, level }) {
  const o = engine.ctx.createOscillator(); o.type = "sine"; o.frequency.value = freq;
  const h = engine.ctx.createOscillator(); h.type = "triangle"; h.frequency.value = freq * 2;
  const hg = engine.ctx.createGain(); hg.gain.value = 0.18;
  const g = envGain(engine, L, level, Math.min(0.35, dur * 0.18), dur);
  o.connect(g); h.connect(hg); hg.connect(g);
  o.start(); h.start(); const end = engine.ctx.currentTime + dur + 1;
  o.stop(end); h.stop(end);
}
/* Bird syllable: fast frequency sweeps on a sine. */
function chirp(engine, L, base) {
  const o = engine.ctx.createOscillator(); const now = engine.ctx.currentTime;
  const dir = L.rng() < 0.5 ? 1 : -1, dur = 0.09 + L.rng() * 0.14;
  o.frequency.setValueAtTime(base, now);
  o.frequency.exponentialRampToValueAtTime(base * (dir > 0 ? 1.35 : 0.72), now + dur * 0.6);
  o.frequency.exponentialRampToValueAtTime(base * (0.9 + L.rng() * 0.15), now + dur);
  o.connect(envGain(engine, L, 0.055 + L.rng() * 0.04, 0.012, dur));
  o.start(now); o.stop(now + dur + 0.15);
}
/* Bell: inharmonic partials with staggered decays. */
function bell(engine, L, freq, level) {
  [[1, 1, 3.2], [2.76, 0.55, 1.9], [5.4, 0.28, 1.0], [8.93, 0.12, 0.5]].forEach(([ratio, amp, dec]) => {
    const o = engine.ctx.createOscillator(); o.type = "sine"; o.frequency.value = freq * ratio;
    o.connect(envGain(engine, L, level * amp, 0.004, dec * (0.8 + L.rng() * 0.4)));
    o.start(); o.stop(engine.ctx.currentTime + dec + 1.2);
  });
}
/* Thunder: brown noise swells through a deep lowpass. */
function rumbleBurst(engine, L, level) {
  const src = engine._noise("brown"); src.loop = false;
  const f = engine._filter("lowpass", 110 + L.rng() * 60);
  const g = engine.ctx.createGain(); const now = engine.ctx.currentTime;
  const dur = 2.6 + L.rng() * 3.2;
  g.gain.setValueAtTime(0, now);
  g.gain.linearRampToValueAtTime(level, now + 0.18 + L.rng() * 0.5);
  g.gain.setTargetAtTime(level * 0.55, now + 0.8, 0.6);
  g.gain.setTargetAtTime(0, now + dur * 0.55, dur * 0.3);
  src.connect(f); f.connect(g); g.connect(L.input);
  src.start(now); src.stop(now + dur + 2);
}
/* A distant vehicle: bandpass noise that approaches and recedes. */
function sweep(engine, L, seconds) {
  const src = engine._noise("pink"); const now = engine.ctx.currentTime;
  const f = engine._filter("bandpass", 240, 1.6);
  f.frequency.setValueAtTime(180, now);
  f.frequency.linearRampToValueAtTime(520, now + seconds * 0.45);
  f.frequency.linearRampToValueAtTime(150, now + seconds);
  const g = engine.ctx.createGain();
  g.gain.setValueAtTime(0, now);
  g.gain.linearRampToValueAtTime(0.14, now + seconds * 0.45);
  g.gain.linearRampToValueAtTime(0, now + seconds);
  src.connect(f); f.connect(g); g.connect(L.input);
  src.start(now); src.stop(now + seconds + 0.2);
}

window.FieldEngine = FieldEngine;

