// ─────────────────────────────────────────────────────────────────────────────
// 70_audio.js — optional procedural sound. Web Audio API only: no samples, no
// network, and no AudioContext until enable() is called from a user gesture.
//
//   const audio = createAudio(ctx);
//   soundButton.onclick = () => (audio.isEnabled() ? audio.disable() : audio.enable());
//   every frame:  audio.update(state);     // { t, prevT, dt, playing, camera, pose }
//
// The graph is built once and has 24 nodes. The count never grows: one-shots
// re-trigger standing voices instead of spawning nodes.
//
//   brown ─┬─ windBP ─── windGain ──────────────────┐  (1) wind bed, gusted by three LFOs
//          ├─ roarLP ─── roarShaper ── roarGain ────┤  (2) engine roar
//          └─ burstLP ── burstGain ─────────────────┤  (4) whump puff / catch knock
//   white ─┬─ airLP ──── airGain ───────────────────┤  (3) air rush, later (4) steam hiss
//          └─ crackBP ── crackDepth ─▶ roarGain.gain    (2) 20–40 Hz crackle (amplitude modulation)
//   thumpOsc ── thumpGain ──────────────────────────┤  (4) low thump
//   clunkOsc ── clunkGain ──────────────────────────┤  (4) metallic clank
//   lfo ×3 ─┬─ lfoDepth ─▶ windGain.gain             │
//           └─ lfoTone ──▶ windBP.detune             ▼
//                                      master ── limiter ── destination
//
// Everything that follows the timeline is steered with setTargetAtTime, so
// pausing, scrubbing and camera cuts glide instead of clicking. Sound keeps no
// memory of the timeline: every level is recomputed from the current state
// (pose, camera distance, playing), and the wind alone remains when paused.
// ─────────────────────────────────────────────────────────────────────────────

function createAudio(ctx) {
  // Repeated factory calls share one instance, and therefore one AudioContext.
  if (ctx.cache && ctx.cache.audio70) return ctx.cache.audio70;

  let T = ctx.C.T;                 // event times of the vehicle on stage; see setTimeline()
  const lowTier = !!(ctx.quality && ctx.quality.tier === 'low');
  const TWO_PI = Math.PI * 2;
  const noop = function () {};

  // ── Mix. Gains are linear, times in seconds, frequencies in hertz. ─────────
  // The limiter (threshold -18 dB, ratio 20) adds about 9 dB of make-up gain of
  // its own, so with MASTER = 0.33 quiet material passes at about unity and the
  // output settles near -6 dBFS however hard the bus is driven (transients may
  // reach about -4). Distant views sit below the threshold; close views lean on it.
  const MASTER = 0.33;
  const FADE_IN_TC = 0.1;          // master time constants: about 98 % of the way after 0.4 s
  const FADE_OUT_TC = 0.07;
  const SUSPEND_AFTER_MS = 450;    // the fade-out is below -55 dB by then
  const HUSH_TC = 0.12;            // how fast the action dies away when playback pauses
  const CUT_TC = 0.04;             // a camera cut changes the perspective at once (still a glide, never a step)
  const CUT_RATIO = 1.5;           // loudness jumping by more than this between two frames is a cut, not a move

  const REF_DIST = 250;            // loudness = 1 / (1 + d / REF_DIST)
  const FALLBACK_DIST = 900;       // used when a state carries no camera or no pose
  const SHOT_FLOOR = 0.3;          // one-shots keep this much of their level however far the camera is

  const WIND_HZ = 400, WIND_Q = 0.7;
  const WIND_PLAY = 0.2, WIND_IDLE = 0.09;
  const GUST = 0.66;               // gust depth: the level swings between (1 - GUST) and (1 + GUST)
  const GUST_CENTS = 420;          // the band rises and falls with the gusts
  const LFO_HZ = [0.047, 0.113, 0.271];

  const BROWN_RMS = 0.2;           // level of the brown-noise loop (its peaks reach about 0.9)
  const ROAR_GAIN = 3.2;
  const ROAR_CURVE = 0.75;         // level and brightness follow (mean throttle) ^ ROAR_CURVE
  const ROAR_LO = 180, ROAR_HI = 1200, ROAR_RES_DB = 3;
  const ROAR_DRIVE = 1.9;
  const ROAR_UP_TC = 0.06, ROAR_DOWN_TC = 0.4;   // the slow fall leaves a rumbling tail at engine cut-off
  const CRACK_HZ = 28, CRACK_Q = 1.1, CRACKLE = 23;

  const RUSH_GAIN = 1.7, RUSH_REF_SPEED = 80;
  const RUSH_HZ = 350, RUSH_HZ_SPAN = 500, RUSH_RES_DB = 4;
  const RUSH_FADE = 0.8;           // the rush is gone by C.T.FLIP; it leaves over this long

  const HISS_GAIN = 0.2, HISS_HZ = 7000, HISS_RES_DB = 8;
  const HISS_DELAY = 0.8, HISS_FADE = 1.5, HISS_FLOOR = 0.2;

  const MAX_STEP = 1.0;            // a larger timeline step is a seek, not playback: no one-shots
  const WHUMP_PITCH = [1.0, 0.9, 1.08];
  const CLUNK_HZ = 17;             // fundamental of the clank's partial comb (the partials are what is heard)

  // ── state ────────────────────────────────────────────────────────────────
  let audio = null;                // AudioContext, created by the first enable()
  let n = null;                    // the nodes that update() steers
  let enabled = false;             // what the viewer asked for
  let dead = false;                // Web Audio missing or broken: stay silent for good
  let running = false;             // the context was running at the last update()
  let wasPlaying = false;
  let suspendTimer = 0;
  let idleFrames = 0;              // update() calls since the context was last seen running
  let resumeTries = 0;             // unanswered resume() calls made from update()
  let clock = 0;                   // audio time of the current update()
  let lastNear = 0;                // loudness factor at the previous update(), to recognise camera cuts
  let clunkHz = CLUNK_HZ;
  let hissHz = HISS_HZ;            // lowered at build time if the device's sample rate cannot carry it
  let sent = {};                   // last target sent to each parameter

  const unit = function (x) { return x > 0 ? (x < 1 ? x : 1) : 0; };      // clamp to 0..1; NaN becomes 0
  const sstep = function (x) { x = unit(x); return x * x * (3 - 2 * x); };
  const pageHidden = function () { return typeof document !== 'undefined' && !!document.hidden; };

  // ── graph ────────────────────────────────────────────────────────────────
  function build() {
    const AC = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
    if (!AC) { dead = true; return false; }
    let ac = null;
    try {
      ac = new AC();
      const sr = ac.sampleRate;
      const rand = ctx.rng(0x70AD10);
      hissHz = Math.min(HISS_HZ, 0.45 * sr);

      // White noise (air rush, hiss, crackle). The amplitude follows the sample
      // rate so the density per hertz, and with it every filtered level, stays
      // the same on 44.1, 48 and 96 kHz devices.
      const nW = Math.floor(sr * (lowTier ? 3.1 : 4.7));
      const bufW = ac.createBuffer(1, nW, sr);
      const dataW = bufW.getChannelData(0);
      const ampW = Math.min(0.95, 0.5 * Math.sqrt(sr / 44100));
      for (let i = 0; i < nW; i++) dataW[i] = (rand() * 2 - 1) * ampW;

      // Brown noise with a pink top (wind, engine roar, thumps): flat to 60 Hz,
      // then falling about 4.5 dB per octave, between brown and pink, so the
      // rumble keeps some body on small speakers. Three one-pole low-passes of
      // the same white noise, a 28 Hz DC blocker, and the tail cross-faded into
      // the head so the loop has no seam.
      const nB = Math.floor(sr * (lowTier ? 4.3 : 6.3));
      const nX = Math.floor(sr * 0.3);
      const raw = new Float32Array(nB + nX);
      const k0 = Math.exp(-TWO_PI * 60 / sr), k1 = Math.exp(-TWO_PI * 265 / sr), k2 = Math.exp(-TWO_PI * 3945 / sr);
      const kd = Math.exp(-TWO_PI * 28 / sr);
      let p0 = 0, p1 = 0, p2 = 0, xz = 0, yz = 0;
      for (let i = -Math.floor(sr * 0.5); i < nB + nX; i++) {       // half a second of run-in settles the filters
        const w = rand() * 2 - 1;
        p0 = k0 * p0 + (1 - k0) * w; p1 = k1 * p1 + (1 - k1) * w; p2 = k2 * p2 + (1 - k2) * w;
        const v = p0 + 0.19 * p1 + 0.058 * p2;
        const y = v - xz + kd * yz; xz = v; yz = y;                 // DC blocker
        if (i >= 0) raw[i] = y;
      }
      const bufB = ac.createBuffer(1, nB, sr);
      const dataB = bufB.getChannelData(0);
      let power = 0, peak = 0;
      for (let i = 0; i < nB; i++) {
        let v = raw[i];
        if (i < nX) { const a = (i + 0.5) / nX * (Math.PI / 2); v = v * Math.sin(a) + raw[nB + i] * Math.cos(a); }
        dataB[i] = v; power += v * v; if (Math.abs(v) > peak) peak = Math.abs(v);
      }
      const rms = Math.sqrt(power / nB) || 1;
      const norm = Math.min(BROWN_RMS / rms, 0.98 / (peak || 1));   // peaks stay under full scale
      for (let i = 0; i < nB; i++) dataB[i] *= norm;

      const gain = function (v) { const g = ac.createGain(); g.gain.value = v; return g; };
      const biquad = function (type, hz, q) { const f = ac.createBiquadFilter(); f.type = type; f.frequency.value = hz; f.Q.value = q; return f; };
      const osc = function (hz) { const o = ac.createOscillator(); o.frequency.value = hz; return o; };

      const srcW = ac.createBufferSource(); srcW.buffer = bufW; srcW.loop = true;
      const srcB = ac.createBufferSource(); srcB.buffer = bufB; srcB.loop = true;

      const master = gain(0);
      const limiter = ac.createDynamicsCompressor();
      limiter.threshold.value = -18; limiter.knee.value = 6; limiter.ratio.value = 20;
      limiter.attack.value = 0.003; limiter.release.value = 0.25;
      master.connect(limiter); limiter.connect(ac.destination);

      // (1) wind bed: band-passed noise; three slow LFOs gust its level and tilt its band
      const windBP = biquad('bandpass', WIND_HZ, WIND_Q);
      const windGain = gain(WIND_IDLE);                             // heard as soon as the master fades in
      const lfoDepth = gain(WIND_IDLE * GUST / 3);
      const lfoTone = gain(GUST_CENTS / 3);
      const lfos = LFO_HZ.map(osc);
      for (let i = 0; i < lfos.length; i++) { lfos[i].connect(lfoDepth); lfos[i].connect(lfoTone); }
      lfoDepth.connect(windGain.gain);
      if (windBP.detune) lfoTone.connect(windBP.detune);
      srcB.connect(windBP); windBP.connect(windGain); windGain.connect(master);

      // (2) engine roar: low-pass, gentle saturation, and a gain the crackle modulates
      const roarLP = biquad('lowpass', ROAR_LO, ROAR_RES_DB);
      const roarShaper = ac.createWaveShaper();
      const curve = new Float32Array(1025);                         // odd length: silence maps to exactly zero
      for (let i = 0; i < 1025; i++) curve[i] = Math.tanh(ROAR_DRIVE * (i / 512 - 1));
      roarShaper.curve = curve;
      if (!lowTier) roarShaper.oversample = '2x';
      const roarGain = gain(0);
      const crackBP = biquad('bandpass', CRACK_HZ, CRACK_Q);        // noise confined to about 20–40 Hz
      const crackDepth = gain(0);
      srcB.connect(roarLP); roarLP.connect(roarShaper); roarShaper.connect(roarGain); roarGain.connect(master);
      srcW.connect(crackBP); crackBP.connect(crackDepth); crackDepth.connect(roarGain.gain);

      // (3) air rush and (4) steam hiss: one low-pass voice, retuned while it is silent
      const airLP = biquad('lowpass', RUSH_HZ, RUSH_RES_DB);
      const airGain = gain(0);
      srcW.connect(airLP); airLP.connect(airGain); airGain.connect(master);

      // (4) one-shot voices, always running and normally silent
      const burstLP = biquad('lowpass', 200, 2);
      const burstGain = gain(0);
      srcB.connect(burstLP); burstLP.connect(burstGain); burstGain.connect(master);
      const thumpOsc = osc(60);
      const thumpGain = gain(0);
      thumpOsc.connect(thumpGain); thumpGain.connect(master);
      const clunkOsc = osc(CLUNK_HZ);
      const clunkGain = gain(0);
      try {
        // Ten partials on a 17 Hz comb, picked to have no simple ratios: 187 Hz … 2.2 kHz,
        // weighted toward the low ones (a heavy clunk, not a bell).
        const partials = [11, 16, 25, 31, 42, 53, 67, 84, 106, 131];
        const re = new Float32Array(160), im = new Float32Array(160);
        for (let i = 0; i < partials.length; i++) {
          const a = (0.55 + 0.45 * rand()) / Math.pow(1 + i, 0.7), ph = rand() * TWO_PI;
          re[partials[i]] = a * Math.cos(ph); im[partials[i]] = a * Math.sin(ph);
        }
        clunkOsc.setPeriodicWave(ac.createPeriodicWave(re, im));
      } catch (err) {
        clunkOsc.type = 'square'; clunkHz = 370; clunkOsc.frequency.value = clunkHz;
      }
      clunkOsc.connect(clunkGain); clunkGain.connect(master);

      srcW.start(0); srcB.start(0); thumpOsc.start(0); clunkOsc.start(0);
      for (let i = 0; i < lfos.length; i++) lfos[i].start(0);

      if (typeof document !== 'undefined' && document.addEventListener) {
        document.addEventListener('visibilitychange', onVisibility);
      }

      audio = ac;
      n = {
        master, limiter, srcW, srcB, lfos, lfoDepth, lfoTone, windBP, windGain,
        roarLP, roarShaper, roarGain, crackBP, crackDepth, airLP, airGain,
        burstLP, burstGain, thumpOsc, thumpGain, clunkOsc, clunkGain,
      };
      return true;
    } catch (err) {
      dead = true; audio = null; n = null;
      try { if (ac && ac.close) { const p = ac.close(); if (p && p.catch) p.catch(noop); } } catch (err2) { /* nothing left to do */ }
      return false;
    }
  }

  // ── power ────────────────────────────────────────────────────────────────
  function resumeContext() {
    if (audio.resume) { const p = audio.resume(); if (p && p.catch) p.catch(noop); }
  }

  function wake() {
    if (suspendTimer) { clearTimeout(suspendTimer); suspendTimer = 0; }
    resumeTries = 0;
    resumeContext();
    const now = audio.currentTime, g = n.master.gain;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(MASTER, now, FADE_IN_TC);
    sent = {};                                                       // every target is sent afresh
  }

  function sleep() {
    const now = audio.currentTime, g = n.master.gain;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(0, now, FADE_OUT_TC);
    if (suspendTimer) clearTimeout(suspendTimer);
    suspendTimer = setTimeout(function () {
      suspendTimer = 0;
      try {
        if ((!enabled || pageHidden()) && audio && audio.state === 'running' && audio.suspend) {
          const p = audio.suspend(); if (p && p.catch) p.catch(noop);
        }
      } catch (err) { /* stays running, but silent */ }
    }, SUSPEND_AFTER_MS);
  }

  // A hidden page stops calling update(), so nothing would follow the film:
  // go quiet and suspend, then come back when the page is shown again.
  function onVisibility() {
    if (!enabled || !audio || !n) return;
    try { if (pageHidden()) sleep(); else wake(); } catch (err) { /* keep whatever state we have */ }
  }

  function enable() {
    if (dead) return false;
    try {
      if (!audio && !build()) return false;
      enabled = true;
      wake();
    } catch (err) {
      enabled = false;
    }
    return enabled;
  }

  function disable() {
    const was = enabled;
    enabled = false;
    if (!audio || !n) return;
    if (!was && (suspendTimer || audio.state !== 'running')) return;  // already fading out, or already asleep
    try { sleep(); } catch (err) { /* nothing to undo */ }
  }

  // ── steering ─────────────────────────────────────────────────────────────
  // Glide a parameter to a new target. Sends only when the target has moved, so
  // the automation timelines stay short. Returns the time constant used (0 when
  // nothing was sent) so a linked parameter can follow in step.
  function aim(key, param, value, tcUp, tcDown) {
    const last = sent[key];
    if (last !== undefined && Math.abs(value - last) <= 2e-5 + 2e-3 * Math.abs(last)) return 0;
    sent[key] = value;
    const tc = (last === undefined || value >= last) ? tcUp : tcDown;
    param.setTargetAtTime(value, clock, tc);
    return tc;
  }

  // Envelopes built only from exponential approaches: each one starts from
  // wherever the parameter happens to be, so overlapping or interrupted shots
  // cannot click.
  function strike(param, at, peak, attackTc, hold, decayTc) {
    param.cancelScheduledValues(at);
    param.setTargetAtTime(peak, at, attackTc);
    param.setTargetAtTime(0, at + hold, decayTc);
  }
  function sweep(param, at, from, to, tc) {
    param.cancelScheduledValues(at);
    param.setTargetAtTime(from, at, 0.002);
    param.setTargetAtTime(to, at + 0.01, tc);
  }

  // Engine start: a falling low thump under a short puff of noise.
  function whump(i, level) {
    const at = clock + 0.01;
    const p = WHUMP_PITCH[i % WHUMP_PITCH.length];
    sweep(n.thumpOsc.frequency, at, 120 * p, 48 * p, 0.09);
    strike(n.thumpGain.gain, at, 0.32 * level, 0.006, 0.045, 0.13);
    sweep(n.burstLP.frequency, at, 900 * p, 140, 0.1);
    strike(n.burstGain.gain, at, 1.25 * level, 0.012, 0.06, 0.14);
  }

  // The catch: a low thud, a knock, and the clank of the two lift pins seating
  // on the arm rails a moment apart (the second rings a little higher).
  function clunk(level) {
    const at = clock + 0.01;
    sweep(n.thumpOsc.frequency, at, 95, 40, 0.12);
    strike(n.thumpGain.gain, at, 0.5 * level, 0.004, 0.05, 0.22);
    sweep(n.burstLP.frequency, at, 2600, 90, 0.03);
    strike(n.burstGain.gain, at, 1.3 * level, 0.002, 0.02, 0.085);
    const f = n.clunkOsc.frequency, g = n.clunkGain.gain;
    f.cancelScheduledValues(at);
    f.setTargetAtTime(clunkHz, at, 0.001);
    f.setTargetAtTime(clunkHz * 1.19, at + 0.09, 0.001);
    g.cancelScheduledValues(at);
    g.setTargetAtTime(1.2 * level, at, 0.0012);
    g.setTargetAtTime(0, at + 0.008, 0.06);
    g.setTargetAtTime(0.9 * level, at + 0.092, 0.0012);
    g.setTargetAtTime(0, at + 0.1, 0.13);
  }

  function hushShots() {
    const list = [n.thumpGain.gain, n.burstGain.gain, n.clunkGain.gain];
    for (let i = 0; i < list.length; i++) { list[i].cancelScheduledValues(clock); list[i].setTargetAtTime(0, clock, 0.04); }
  }

  function update(state) {
    if (!enabled || !audio || !n || !state) return;
    try {
      if (audio.state !== 'running') {
        // Left suspended (an interruption, or enable() ran outside a gesture): try again
        // now and then, for about a minute; after that only enable() wakes it.
        running = false;
        if (++idleFrames >= 90) { idleFrames = 0; if (resumeTries < 40 && !pageHidden()) { resumeTries++; resumeContext(); } }
        return;
      }
      if (!running) { running = true; idleFrames = 0; resumeTries = 0; sent = {}; }
      clock = audio.currentTime;

      const t = +state.t || 0;
      const prevT = typeof state.prevT === 'number' ? state.prevT : t;
      const playing = !!state.playing;
      const pose = state.pose || null;
      const cam = state.camera || null;

      // Camera-to-vehicle distance sets the loudness of everything the vehicle does.
      let dist = FALLBACK_DIST;
      if (cam && cam.position && pose && pose.pos) {
        const dx = cam.position.x - pose.pos.x, dy = cam.position.y - pose.pos.y, dz = cam.position.z - pose.pos.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d >= 0 && d < Infinity) dist = d;
      }
      const near = 1 / (1 + dist / REF_DIST);
      const cut = lastNear > 0 && (near > lastNear * CUT_RATIO || near * CUT_RATIO < lastNear);
      lastNear = near;
      const fall = !playing ? HUSH_TC : cut ? CUT_TC : 0;           // 0: use the layer's own release

      // (1) wind bed: always there, a little fuller while the film runs
      const wind = playing ? WIND_PLAY : WIND_IDLE;
      let tc = aim('wind', n.windGain.gain, wind, 0.5, 0.5);
      if (tc) n.lfoDepth.gain.setTargetAtTime(wind * GUST / 3, clock, tc);

      // (2) engine roar: level and brightness follow the mean flame level
      let thr = 0;
      const th = pose ? pose.throttle : null;
      if (th && th.length) { for (let i = 0; i < th.length; i++) thr += unit(th[i]); thr /= th.length; }
      else if (typeof th === 'number') thr = unit(th);
      const push = Math.pow(thr, ROAR_CURVE);
      const roar = playing ? ROAR_GAIN * push * near : 0;
      tc = aim('roar', n.roarGain.gain, roar, cut ? CUT_TC : ROAR_UP_TC, fall || ROAR_DOWN_TC);
      if (tc) n.crackDepth.gain.setTargetAtTime(roar * CRACKLE, clock, tc);      // crackle depth stays proportional
      if (playing) aim('roarHz', n.roarLP.frequency, ROAR_LO * Math.pow(ROAR_HI / ROAR_LO, push), 0.09, 0.2);   // 180 Hz idling, 1200 Hz flat out

      // (3) air rush in the horizontal descent, (4) steam hiss after the catch.
      // They lie 17 s apart on the timeline and share one voice.
      let air = 0, airHz = hissHz, airRes = HISS_RES_DB;
      if (t < 0.5 * (T.FLIP + T.CATCH)) {
        const sp = pose ? Math.min(1.5, Math.max(0, (+pose.speed || 0) / RUSH_REF_SPEED)) : 0;
        if (playing && t < T.FLIP) {
          // buffeting, in step with the slow breathing of the vehicle's attitude
          const buffet = 1 + 0.12 * Math.sin(2.2 * t + 0.4) + 0.08 * Math.sin(5.6 * t + 1.7) + 0.05 * Math.sin(13.7 * t + 0.9);
          air = RUSH_GAIN * sp * near * buffet * (1 - sstep((t - (T.FLIP - RUSH_FADE)) / RUSH_FADE));
        }
        airHz = RUSH_HZ + RUSH_HZ_SPAN * sp; airRes = RUSH_RES_DB;
      } else {
        const since = t - (T.CATCH + HISS_DELAY);
        const vent = pose ? unit(pose.vent) : 0;
        if (playing && since > 0 && vent > 0) {
          air = HISS_GAIN * sstep(since / HISS_FADE) * Math.pow(vent, 0.6) * (HISS_FLOOR + (1 - HISS_FLOOR) * near);
        }
      }
      aim('air', n.airGain.gain, air, cut ? CUT_TC : 0.08, fall || 0.12);
      aim('airHz', n.airLP.frequency, airHz, 0.2, 0.2);
      aim('airRes', n.airLP.Q, airRes, 0.2, 0.2);

      // (4) one-shots: fired when playback itself crosses the event time
      const step = t - prevT;
      if (playing && step > 0 && step <= MAX_STEP) {
        const level = SHOT_FLOOR + (1 - SHOT_FLOOR) * near;
        for (let i = 0; i < 3; i++) {
          const ti = T.IGNITE + i * T.ENGINE_STAGGER;
          if (prevT < ti && ti <= t) whump(i, level);
        }
        if (prevT < T.CATCH && T.CATCH <= t) clunk(level);
      } else if (!playing && wasPlaying) {
        hushShots();
      }
      wasPlaying = playing;
    } catch (err) {
      // Sound must never take the picture down with it.
      enabled = false; dead = true;
      try { sleep(); } catch (err2) { /* already silent, or beyond help */ }
    }
  }

  // Follow another vehicle's timeline (it needs IGNITE, ENGINE_STAGGER, FLIP and CATCH).
  function setTimeline(next) { T = next; }

  const api = { enable, disable, isEnabled: function () { return enabled; }, update, setTimeline };
  if (ctx.cache) ctx.cache.audio70 = api;
  return api;
}
