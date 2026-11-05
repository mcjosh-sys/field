"use strict";
/* Headless engine test: runs the real static/audio.js against a fake
   Web Audio API. Covers layer building, per-layer controls and — most
   importantly — scene transitions that must never cut the audio:
   shared layers morph in place, removed layers fade then are removed,
   pinned layers survive, and touching a fading layer keeps it.

   Run:  node tests/engine_smoke.js        (exit 0 = pass)
*/
const fs = require("fs"), vm = require("vm"), path = require("path");

class Param {
  constructor(v = 0) { this.value = v; }
  setValueAtTime(v) { this.value = v; }
  linearRampToValueAtTime(v) { this.value = v; }
  exponentialRampToValueAtTime(v) { this.value = v; }
  setTargetAtTime(v) { this.value = v; }
  cancelScheduledValues() {}
  cancelAndHoldAtTime() {}
}
class Node_ {
  constructor() { this.connections = []; }
  connect(n) { this.connections.push(n); return n; }
  disconnect() { this.connections = []; }
  start() {} stop() {}
}
class FakeCtx {
  constructor() { this.currentTime = 0; this.sampleRate = 48000; this.destination = new Node_(); this.state = "suspended"; }
  createGain() { const n = new Node_(); n.gain = new Param(1); return n; }
  createBiquadFilter() { const n = new Node_(); n.frequency = new Param(1000); n.Q = new Param(1); n.type = "lowpass"; return n; }
  createOscillator() { const n = new Node_(); n.frequency = new Param(440); n.detune = new Param(0); n.type = "sine"; return n; }
  createBufferSource() { const n = new Node_(); n.buffer = null; n.loop = false; return n; }
  createBuffer(ch, len) { const d = Array.from({ length: ch }, () => new Float32Array(len)); return { getChannelData: (i) => d[i] }; }
  createConvolver() { const n = new Node_(); n.buffer = null; return n; }
  createDelay() { const n = new Node_(); n.delayTime = new Param(0); return n; }
  createDynamicsCompressor() { const n = new Node_(); for (const k of ["threshold", "knee", "ratio", "attack", "release"]) n[k] = new Param(); return n; }
  createAnalyser() { const n = new Node_(); n.fftSize = 2048; n.smoothingTimeConstant = 0; n.getByteFrequencyData = (a) => a.fill(64); n.getByteTimeDomainData = (a) => a.fill(140); return n; }
  createStereoPanner() { const n = new Node_(); n.pan = new Param(0); return n; }
  async resume() { this.state = "running"; }
  async suspend() { this.state = "suspended"; }
}

const sandbox = { window: { AudioContext: FakeCtx }, console, setInterval, clearInterval, setTimeout, clearTimeout, Math };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "static", "audio.js"), "utf8"), sandbox);

const layer = (kind, level = 0.5) => ({ kind, label: kind, level, pan: 0, rate: 1, tone: 0.5 });
const score = (seed, layers) => ({
  title: "t", text: "t", seed, environments: [], moods: [],
  music: { root_midi: 48, root_name: "C", mode: "dorian", scale: [0, 2, 3, 5, 7, 9, 10], chord_every_s: 20 },
  character: { space: 0.5, brightness: 0.5, density: 0.5, motion: 0.5, intensity: 0.6 },
  palette: ["#000", "#111", "#222", "#333"], layers,
});
const ALL = ["rain", "ocean", "wind", "stream", "thunder", "birds", "insects", "leaves",
  "fire", "drips", "city", "pad", "motes", "chimes", "rumble"];

let failures = 0;
const check = (name, cond) => { console.log(`${cond ? "ok  " : "FAIL"} ${name}`); if (!cond) failures++; };

(async () => {
  const engine = new sandbox.window.FieldEngine();
  engine.loadScore(score(42, ALL.map((k) => layer(k))));
  check("all 15 layer kinds build", engine.layers.size === 15);
  await engine.play();
  for (let t = 0; t < 120; t += 0.4) { engine.ctx.currentTime = t; engine._tick(); }
  check("2 min of generative ticks without error", true);

  // --- per-layer character controls -------------------------------------
  engine.setLayerTone("rain", 0.1); engine.setLayerActivity("rain", 1.8);
  engine.setLayerSpace("rain", 0.9); engine.setLayerPan("rain", -0.6);
  const rain = engine.getLayerStates().find((s) => s.kind === "rain");
  check("per-layer tone/activity/space/pan apply",
    rain.tone === 0.1 && rain.activity === 1.8 && rain.space === 0.9 && rain.pan === -0.6);

  // --- scene transition: morph + fade, never a cut -----------------------
  engine.ctx.currentTime = 200;
  const padBefore = engine.layers.get("pad"), birdsBefore = engine.layers.get("birds");
  engine.setPinned("birds", true);
  engine.loadScore(score(7, [layer("ocean", 0.7), layer("pad", 0.25), layer("wind")]), { transition: 4 });
  check("still playing, context never suspended", engine.playing && engine.ctx.state === "running");
  check("shared pad morphs in place (same layer object)", engine.layers.get("pad") === padBefore);
  check("pad level morphs to new scene", engine.layers.get("pad").userLevel === 0.25);
  check("pinned birds survive scene change", engine.layers.get("birds") === birdsBefore);
  check("new ocean layer appears", engine.layers.has("ocean"));
  check("removed rain still sounding mid-transition", engine.layers.has("rain"));
  check("rain reported as fading", engine.getLayerStates().find((s) => s.kind === "rain").fading === true);

  // Touching a fading layer keeps it.
  engine.setLayerLevel("leaves", 0.4);
  for (let t = 200; t < 212; t += 0.4) { engine.ctx.currentTime = t; engine._tick(); }
  check("faded rain removed after transition", !engine.layers.has("rain"));
  check("touched leaves layer was kept", engine.layers.has("leaves"));
  check("birds/ocean/pad/wind still present",
    ["birds", "ocean", "pad", "wind"].every((k) => engine.layers.has(k)));

  // Unpinning a layer that is not in the current scene fades it out.
  engine.setPinned("birds", false);
  check("unpinned extra starts fading", engine.getLayerStates().find((s) => s.kind === "birds").fading === true);
  for (let t = 212; t < 224; t += 0.4) { engine.ctx.currentTime = t; engine._tick(); }
  check("unpinned birds eventually removed", !engine.layers.has("birds"));

  // Blend of 0 while playing = instant swap, master still untouched.
  engine.loadScore(score(3, [layer("rain"), layer("pad")]), { transition: 0 });
  check("zero blend swaps instantly", engine.layers.has("rain") && !engine.layers.has("ocean"));
  check("zero blend leaves nothing fading",
    engine.getLayerStates().every((s) => !s.fading && !s.fadingIn));

  // Scene change while paused: no stuck fades, pins still honoured.
  engine.setPinned("rain", true);
  engine.pause(0.1);
  engine.loadScore(score(4, [layer("wind"), layer("pad")]), { transition: 8 });
  check("paused load keeps pinned rain", engine.layers.has("rain"));
  check("paused load has no pending fades",
    engine.getLayerStates().every((s) => !s.fading));

  console.log(failures ? `\n${failures} FAILURE(S)` : "\nENGINE SMOKE: PASS");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("ENGINE SMOKE: ERROR", e); process.exit(1); });
