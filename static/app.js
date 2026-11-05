"use strict";
/* FIELD app: compose (python backend) -> perform (Web Audio) -> watch. */
const $ = (id) => document.getElementById(id);
const engine = new FieldEngine();
let score = null, presets = [], elapsedTimer = null, playStartedAt = null;
let blendSeconds = 6;
const expandedLayers = new Set();

const els = {
  text: $("scene-text"), compose: $("btn-compose"), surprise: $("btn-surprise"),
  error: $("compose-error"), presets: $("presets"), play: $("btn-play"),
  playIcon: $("play-icon"), status: $("status"), clock: $("clock"),
  npTitle: $("np-title"), npSub: $("np-sub"), mixer: $("mixer"),
  mixerNote: $("mixer-note"), meta: $("scene-meta"), save: $("btn-save"),
  saveNote: $("save-note"), savedWrap: $("saved-wrap"), savedList: $("saved-list"),
  fade: $("btn-fade"),
};

async function api(path, options) {
  const res = await fetch(path, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `request failed (${res.status})`);
  return data;
}
const postJSON = (path, body) => api(path, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

async function compose(text) {
  const clean = (text || "").trim();
  if (!clean) { showError("Describe a scene first — a place, a weather, a time of day."); return; }
  showError("");
  els.compose.disabled = true; els.compose.textContent = "Composing…";
  try {
    const fresh = await postJSON("/api/compose", { text: clean });
    applyScore(fresh);
    await engine.play(); // the click is a user gesture, so audio may start
  } catch (err) {
    showError(err.message + " — is the python server running?");
  } finally {
    els.compose.disabled = false; els.compose.textContent = "Compose soundscape";
  }
}

function showError(msg) { els.error.hidden = !msg; els.error.textContent = msg; }

function applyScore(fresh) {
  const wasPlaying = engine.playing;
  score = fresh;
  engine.loadScore(score, { transition: blendSeconds }); // blends if playing
  const [c1, c2, c3, c4] = score.palette;
  const root = document.documentElement.style;
  root.setProperty("--c1", c1); root.setProperty("--c2", c2);
  root.setProperty("--c3", c3); root.setProperty("--c4", c4);
  els.npTitle.textContent = score.title;
  els.npSub.textContent =
    `${score.environments.join(" · ")} — in ${score.music.root_name} ${score.music.mode.replace("_", " ")}, never repeating`;
  els.meta.hidden = false;
  $("scene-title").textContent = score.title;
  $("meta-key").textContent = score.music.root_name;
  $("meta-mode").textContent = score.music.mode.replace("_", " ");
  $("meta-env").textContent = score.environments.join(", ");
  $("meta-mood").textContent = score.moods.length ? score.moods.join(", ") : "—";
  $("meta-seed").textContent = "#" + (score.seed % 100000);
  $("meta-layers").textContent = String(score.layers.length);
  els.saveNote.textContent = "";
  syncCharacterSliders();
  renderMixer(); // engine.onlayers also fires; render is idempotent
  els.play.disabled = false;
  viz.setPalette(score.palette);
  if (!wasPlaying) resetClock(); // a mid-play scene change keeps the clock
  if (wasPlaying && blendSeconds > 0) {
    els.npSub.textContent += ` — blending over ${blendSeconds}s`;
  }
}

/* ------------------------------------------------------------ mixer --- */
/* The mixer mirrors the engine, not the score: it lists every layer that
   is actually sounding — including pinned/kept layers from earlier scenes
   and layers still fading out during a blend. */
const dotByKind = new Map();
let renderQueued = false;

function requestRender() {
  const active = document.activeElement;
  if (active && active.type === "range" && els.mixer.contains(active)) {
    renderQueued = true; return; // never yank a slider mid-drag
  }
  renderMixer();
}

function miniControl(label, min, max, value, format, onInput, ariaLabel) {
  const wrap = document.createElement("label"); wrap.className = "ctl";
  const head = document.createElement("span");
  const out = document.createElement("output"); out.className = "mono";
  out.textContent = format(value);
  head.append(document.createTextNode(label + " "), out);
  const input = document.createElement("input");
  input.type = "range"; input.min = String(min); input.max = String(max);
  input.value = String(value); input.setAttribute("aria-label", ariaLabel);
  input.addEventListener("input", () => { out.textContent = format(+input.value); onInput(+input.value); });
  wrap.append(head, input);
  return wrap;
}

function renderMixer() {
  renderQueued = false;
  const states = engine.getLayerStates();
  els.mixer.innerHTML = ""; dotByKind.clear();
  if (!states.length) {
    els.mixerNote.textContent = "compose a scene to build the mix";
    return;
  }
  const pinned = states.filter((s) => s.pinned).length;
  const fading = states.filter((s) => s.fading).length;
  els.mixerNote.textContent =
    `${states.length} layers sounding · blend ${blendSeconds}s` +
    (pinned ? ` · ${pinned} pinned` : "") + (fading ? ` · ${fading} fading out` : "") +
    " · pin a layer to carry it into the next scene";

  for (const st of states) {
    const row = document.createElement("div");
    row.className = "layer-row" + (st.muted ? " muted" : "") + (st.fading ? " fading" : "");
    const main = document.createElement("div"); main.className = "layer-main";

    const name = document.createElement("div"); name.className = "layer-name";
    const dot = document.createElement("span"); dot.className = "layer-dot";
    dotByKind.set(st.kind, dot);
    const kindEl = document.createElement("span"); kindEl.className = "layer-kind";
    kindEl.textContent = st.kind;
    name.append(dot, document.createTextNode(st.label), kindEl);
    const tags = document.createElement("div"); tags.className = "layer-tags";
    const addTag = (text, cls) => {
      const t = document.createElement("span"); t.className = "tag " + cls;
      t.textContent = text; tags.append(t);
    };
    if (st.fading) addTag("fading out", "tag-fading");
    if (st.fadingIn) addTag("fading in", "");
    if (st.pinned) addTag("pinned", "tag-pinned");
    else if (!st.inScore && !st.fading) addTag("kept", "");
    if (tags.children.length) name.append(tags);

    const slider = document.createElement("input");
    slider.type = "range"; slider.min = "0"; slider.max = "100";
    slider.value = String(Math.round(st.level * 100));
    slider.setAttribute("aria-label", `${st.label} level`);
    const val = document.createElement("output"); val.className = "layer-val mono";
    val.textContent = slider.value;
    slider.addEventListener("input", () => {
      val.textContent = slider.value;
      engine.setLayerLevel(st.kind, slider.value / 100);
      if (row.classList.contains("muted") && +slider.value > 0) {
        row.classList.remove("muted"); mute.setAttribute("aria-pressed", "false");
        engine.setMuted(st.kind, false);
      }
    });

    const btns = document.createElement("div"); btns.className = "layer-btns";
    const mute = document.createElement("button");
    mute.className = "mute-btn"; mute.type = "button"; mute.textContent = "MUTE";
    mute.setAttribute("aria-pressed", String(st.muted));
    mute.title = `Mute ${st.label}`;
    mute.addEventListener("click", () => {
      const muted = !row.classList.contains("muted");
      row.classList.toggle("muted", muted);
      mute.setAttribute("aria-pressed", String(muted));
      engine.setMuted(st.kind, muted);
    });
    const pin = document.createElement("button");
    pin.className = "pin-btn"; pin.type = "button"; pin.textContent = "PIN";
    pin.setAttribute("aria-pressed", String(st.pinned));
    pin.title = st.pinned
      ? "Pinned: survives scene changes. Click to release."
      : "Pin: keep this layer (with your settings) across scene changes";
    pin.addEventListener("click", () => engine.setPinned(st.kind, !st.pinned, blendSeconds));
    const exp = document.createElement("button");
    exp.className = "exp-btn"; exp.type = "button"; exp.textContent = "TUNE";
    exp.setAttribute("aria-expanded", String(expandedLayers.has(st.kind)));
    exp.title = `Character controls for ${st.label}`;
    btns.append(mute, pin, exp);
    main.append(name, slider, val, btns);

    const detail = document.createElement("div"); detail.className = "layer-detail";
    detail.hidden = !expandedLayers.has(st.kind);
    detail.append(
      miniControl("Tone", 0, 100, Math.round(st.tone * 100), (v) => v,
        (v) => engine.setLayerTone(st.kind, v / 100), `${st.label} tone`),
      miniControl("Activity", 10, 220, Math.round(st.activity * 100),
        (v) => (v / 100).toFixed(1) + "×",
        (v) => engine.setLayerActivity(st.kind, v / 100), `${st.label} activity`),
      miniControl("Space", 0, 100, Math.round(st.space * 100), (v) => v,
        (v) => engine.setLayerSpace(st.kind, v / 100), `${st.label} reverb space`),
      miniControl("Pan", -50, 50, Math.round(st.pan * 50),
        (v) => (v === 0 ? "C" : v < 0 ? "L" + (-v) : "R" + v),
        (v) => engine.setLayerPan(st.kind, v / 50), `${st.label} pan`),
    );
    const reset = document.createElement("button");
    reset.className = "reset-btn"; reset.type = "button"; reset.textContent = "Reset character";
    reset.addEventListener("click", () => { engine.resetLayerCharacter(st.kind); renderMixer(); });
    detail.append(reset);
    exp.addEventListener("click", () => {
      const open = detail.hidden;
      detail.hidden = !open;
      exp.setAttribute("aria-expanded", String(open));
      open ? expandedLayers.add(st.kind) : expandedLayers.delete(st.kind);
    });

    row.append(main, detail);
    els.mixer.append(row);
  }
}

/* -------------------------------------------------------- transport --- */
function syncCharacterSliders() {
  for (const key of ["density", "brightness", "space", "motion"]) {
    const input = $("ctl-" + key), out = $(key + "-out");
    input.value = String(Math.round(engine.params[key] * 100));
    out.textContent = input.value;
  }
}
function wireControls() {
  $("ctl-volume").addEventListener("input", (e) => {
    $("vol-out").textContent = e.target.value;
    engine.setVolume(e.target.value / 100);
  });
  $("ctl-blend").addEventListener("input", (e) => {
    blendSeconds = +e.target.value;
    engine.blend = blendSeconds;
    $("blend-out").textContent = blendSeconds + "s";
  });
  els.mixer.addEventListener("change", () => { if (renderQueued) renderMixer(); });
  const setters = {
    density: (v) => engine.setDensity(v), brightness: (v) => engine.setBrightness(v),
    motion: (v) => engine.setMotion(v), space: (v) => engine.setSpace(v),
  };
  for (const [key, fn] of Object.entries(setters)) {
    let timer = null;
    $("ctl-" + key).addEventListener("input", (e) => {
      $(key + "-out").textContent = e.target.value;
      const v = e.target.value / 100;
      if (key === "space") { // regenerating the impulse is the pricey one
        clearTimeout(timer); timer = setTimeout(() => fn(v), 220);
      } else fn(v);
    });
  }
  els.play.addEventListener("click", async () => {
    if (engine.playing) engine.pause(); else await engine.play();
  });
  els.fade.addEventListener("click", () => { if (engine.playing) engine.pause(10); });
  els.compose.addEventListener("click", () => compose(els.text.value));
  els.text.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) compose(els.text.value);
  });
  els.surprise.addEventListener("click", () => {
    if (!presets.length) return;
    const pick = presets[Math.floor(Math.random() * presets.length)];
    els.text.value = pick; compose(pick);
  });
  els.save.addEventListener("click", saveScene);
  document.addEventListener("keydown", (e) => {
    const typing = /TEXTAREA|INPUT/.test(document.activeElement.tagName);
    if (e.code === "Space" && !typing && score) {
      e.preventDefault();
      engine.playing ? engine.pause() : engine.play();
    }
  });
}

engine.onlayers = requestRender;
engine.onstate = () => {
  document.body.classList.toggle("playing", engine.playing);
  els.playIcon.textContent = engine.playing ? "❚❚" : "▶";
  els.status.textContent = engine.playing ? "● live synthesis" : score ? "paused" : "idle";
  if (engine.playing) startClock(); else stopClock();
};
function resetClock() { playStartedAt = null; els.clock.textContent = "00:00"; }
function startClock() {
  if (playStartedAt === null) playStartedAt = Date.now();
  stopClock();
  elapsedTimer = setInterval(() => {
    const s = Math.floor((Date.now() - playStartedAt) / 1000);
    els.clock.textContent =
      String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
  }, 500);
}
function stopClock() { clearInterval(elapsedTimer); }

/* ------------------------------------------------------ saved scenes --- */
async function saveScene() {
  if (!score) return;
  try {
    await postJSON("/api/scenes", { text: score.text, name: score.title, score });
    els.saveNote.textContent = "saved";
    loadSaved();
  } catch (err) { els.saveNote.textContent = err.message; }
}
async function loadSaved() {
  try {
    const { scenes } = await api("/api/scenes");
    els.savedWrap.hidden = scenes.length === 0;
    els.savedList.innerHTML = "";
    for (const scene of scenes) {
      const li = document.createElement("li");
      const open = document.createElement("button");
      open.className = "link"; open.type = "button"; open.textContent = scene.name;
      open.addEventListener("click", async () => {
        els.text.value = scene.text;
        applyScore(scene.score);
        await engine.play();
      });
      const del = document.createElement("button");
      del.className = "del"; del.type = "button"; del.textContent = "delete";
      del.addEventListener("click", async () => {
        await api("/api/scenes/" + scene.id, { method: "DELETE" }); loadSaved();
      });
      li.append(open, del); els.savedList.append(li);
    }
  } catch (err) { /* backend offline: saved list simply stays hidden */ }
}

/* ------------------------------------------------------ visualisation -- */
/* Strata lines from the live spectrum + slow drifting motes. Colours come
   from the score palette, so each place looks like it sounds. */
const viz = {
  canvas: $("field"), palette: ["#0b0e0c", "#44554a", "#8fa393", "#e8e4d8"],
  motes: [], t: 0,
  setPalette(p) { this.palette = p; },
  init() {
    this.ctx = this.canvas.getContext("2d");
    const resize = () => {
      this.canvas.width = innerWidth * devicePixelRatio;
      this.canvas.height = innerHeight * devicePixelRatio;
    };
    addEventListener("resize", resize); resize();
    for (let i = 0; i < 90; i++) this.motes.push({
      x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 1.9,
      vx: (Math.random() - 0.5) * 0.00035, vy: -0.00008 - Math.random() * 0.0003,
      phase: Math.random() * Math.PI * 2,
    });
    this.freq = new Uint8Array(512); this.layerData = new Uint8Array(128);
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const frame = () => { this.draw(reduced); requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
  },
  draw(reduced) {
    const { ctx, canvas } = this, W = canvas.width, H = canvas.height;
    const [bg, mid, light, pale] = this.palette;
    this.t += reduced ? 0.0015 : 0.005;
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    let level = 0;
    if (engine.analyser && engine.playing) {
      engine.analyser.getByteFrequencyData(this.freq);
      level = this.freq.slice(0, 90).reduce((a, b) => a + b, 0) / (90 * 255);
    }
    // five strata: spectrum bent into slow terrain lines
    for (let s = 0; s < 5; s++) {
      const baseY = H * (0.52 + s * 0.085);
      ctx.beginPath();
      ctx.strokeStyle = s < 2 ? mid : light;
      ctx.globalAlpha = 0.16 + s * 0.07 + level * 0.35;
      ctx.lineWidth = (1 + s * 0.5) * devicePixelRatio;
      for (let x = 0; x <= W; x += W / 110) {
        const u = x / W;
        const bin = this.freq[Math.floor(u * 160)] / 255;
        const y = baseY
          - Math.sin(u * 5.2 + this.t * (0.5 + s * 0.17) + s * 1.7) * H * 0.012
          - bin * H * (0.02 + s * 0.016) * (0.3 + level * 1.6);
        x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // motes drifting up like spores / dust / snow, breathing with the sound
    ctx.fillStyle = pale;
    for (const m of this.motes) {
      if (!reduced) {
        m.x += m.vx * (0.5 + engine.params.motion) + Math.sin(this.t * 2 + m.phase) * 0.00012;
        m.y += m.vy * (0.6 + engine.params.motion * 0.7);
        if (m.y < -0.02) { m.y = 1.02; m.x = Math.random(); }
        if (m.x < -0.02) m.x = 1.02; if (m.x > 1.02) m.x = -0.02;
      }
      const tw = 0.35 + 0.65 * Math.abs(Math.sin(this.t * 1.4 + m.phase));
      ctx.globalAlpha = (0.1 + tw * 0.3) * (0.45 + level * 1.1);
      ctx.beginPath();
      ctx.arc(m.x * W, m.y * H, m.r * devicePixelRatio * (0.8 + level * 0.9), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    this.updateDots();
  },
  updateDots() { // mixer dots pulse with each layer's real output level
    if (!engine.playing) return;
    for (const [kind, dot] of dotByKind) {
      const an = engine.layerAnalysers.get(kind); if (!an) continue;
      an.getByteTimeDomainData(this.layerData);
      let sum = 0;
      for (let i = 0; i < this.layerData.length; i++) {
        const v = (this.layerData[i] - 128) / 128; sum += v * v;
      }
      const rms = Math.sqrt(sum / this.layerData.length);
      dot.style.transform = `scale(${1 + Math.min(1.6, rms * 9)})`;
      dot.style.opacity = String(0.3 + Math.min(0.7, rms * 5));
    }
  },
};

/* ---------------------------------------------------------------- boot --- */
(async function boot() {
  wireControls(); viz.init();
  try {
    presets = (await api("/api/presets")).presets;
    for (const text of presets) {
      const chip = document.createElement("button");
      chip.className = "chip"; chip.type = "button"; chip.textContent = text;
      chip.addEventListener("click", () => { els.text.value = text; compose(text); });
      els.presets.append(chip);
    }
  } catch (err) {
    showError("Backend unreachable — start it with: python3 server.py");
  }
  loadSaved();
})();
