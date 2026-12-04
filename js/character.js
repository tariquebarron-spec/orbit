// character.js — the companion's body.
//
// Tolan's first animation system was "a state machine coordinating authored
// keyframes and procedural movements." That's exactly the right shape, and it
// does not need a 3D engine: a handful of SVG layers whose transforms are
// driven by sine waves, plus a state machine that sets targets the renderer
// eases toward. Nothing ever snaps, so it always reads as alive.

const FORMS = {
  orb: { body: 'M 0,-46 C 26,-46 44,-26 44,2 C 44,30 24,48 0,48 C -24,48 -44,30 -44,2 C -44,-26 -26,-46 0,-46 Z', wisps: 3 },
  crystal: { body: 'M 0,-52 L 38,-8 L 22,46 L -22,46 L -38,-8 Z', wisps: 2 },
  wisp: { body: 'M 0,-50 C 30,-40 40,-10 30,22 C 22,44 8,52 0,52 C -8,52 -22,44 -30,22 C -40,-10 -30,-40 0,-50 Z', wisps: 5 },
  moth: { body: 'M 0,-40 C 20,-44 36,-28 34,-4 C 32,24 18,46 0,46 C -18,46 -32,24 -34,-4 C -36,-28 -20,-44 0,-40 Z', wisps: 4 },
};

// Per-state animation targets. The renderer eases toward whichever is active.
const STATES = {
  idle:      { glow: 0.55, lean: 0,    eyeOpen: 1.00, eyeY: 0,    bob: 1.0, breathe: 1.0, sat: 1.00, ring: 0.00, antenna: 0,     speakEnv: 0, browY: 0,  browTilt: 0,  browCurve: 1.0 },
  listening: { glow: 1.00, lean: 0.06, eyeOpen: 1.18, eyeY: -1.5, bob: 0.5, breathe: 1.3, sat: 1.10, ring: 1.00, antenna: -0.22, speakEnv: 0, browY: -4, browTilt: 0,  browCurve: 1.9 },
  thinking:  { glow: 0.65, lean: -0.05,eyeOpen: 0.72, eyeY: -5,   bob: 0.7, breathe: 0.8, sat: 0.92, ring: 0.00, antenna: 0.16,  speakEnv: 0, browY: -3, browTilt: 7,  browCurve: 0.9 },
  speaking:  { glow: 0.88, lean: 0.03, eyeOpen: 1.02, eyeY: 0,    bob: 1.2, breathe: 1.6, sat: 1.05, ring: 0.00, antenna: -0.08, speakEnv: 1, browY: -1, browTilt: 0,  browCurve: 1.2 },
  happy:     { glow: 1.00, lean: 0,    eyeOpen: 0.40, eyeY: 1,    bob: 2.2, breathe: 1.8, sat: 1.18, ring: 0.35, antenna: -0.30, speakEnv: 0, browY: -7, browTilt: 0,  browCurve: 2.6 },
  concerned: { glow: 0.42, lean: -0.08,eyeOpen: 0.82, eyeY: 2,    bob: 0.4, breathe: 0.6, sat: 0.72, ring: 0.00, antenna: 0.26,  speakEnv: 0, browY: 2,  browTilt: 0,  browCurve: -1.1 },
  asleep:    { glow: 0.25, lean: 0.02, eyeOpen: 0.04, eyeY: 2,    bob: 0.3, breathe: 0.5, sat: 0.55, ring: 0.00, antenna: 0.34,  speakEnv: 0, browY: 5,  browTilt: 0,  browCurve: 0.2 },
};

// Eye geometry, in one place so the lid and iris stay in proportion.
const EYE_R = 23;

const SVG_NS = 'http://www.w3.org/2000/svg';
const el = (name, attrs = {}) => {
  const n = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};
const lerp = (a, b, t) => a + (b - a) * t;

export class Character {
  constructor(mount, persona) {
    this.mount = mount;
    this.persona = persona;
    this.state = 'idle';
    this.target = { ...STATES.idle };
    this.cur = { ...STATES.idle };
    this.t = 0;
    this.blink = 0;
    this.nextBlink = 2 + Math.random() * 4;
    this.gaze = { x: 0, y: 0, tx: 0, ty: 0, next: 1.5 };
    this.envelope = 0;       // speech loudness, 0-1
    this.sparkles = [];
    this.running = false;
    this.build();
  }

  build() {
    const form = FORMS[this.persona.form] || FORMS.orb;
    const hue = Number(this.persona.hue ?? 188);
    const accent = Number(this.persona.accent ?? 44);
    this.mount.innerHTML = '';
    // Unique suffix so two characters on one page (the setup preview and the
    // real one) never collide on gradient / clip-path ids.
    const uid = this.uid = `c${(Character._n = (Character._n || 0) + 1)}`;

    // Tight viewBox — the creature should fill its frame, not float in it.
    const svg = el('svg', {
      viewBox: '-62 -84 124 172', class: 'char-svg',
      xmlns: SVG_NS, 'aria-hidden': 'true',
    });

    // Gradients and filters.
    const defs = el('defs');
    const grad = el('radialGradient', { id: `bodyGrad-${uid}`, cx: '36%', cy: '26%', r: '86%' });
    grad.append(
      el('stop', { offset: '0%',   'stop-color': `hsl(${hue} 96% 82%)` }),
      el('stop', { offset: '46%',  'stop-color': `hsl(${hue} 86% 58%)` }),
      el('stop', { offset: '100%', 'stop-color': `hsl(${(hue + 26) % 360} 76% 34%)` }),
    );
    const coreGrad = el('radialGradient', { id: `coreGrad-${uid}`, cx: '50%', cy: '50%', r: '60%' });
    coreGrad.append(
      el('stop', { offset: '0%',   'stop-color': `hsl(${accent} 100% 86%)`, 'stop-opacity': '0.95' }),
      el('stop', { offset: '100%', 'stop-color': `hsl(${accent} 100% 62%)`, 'stop-opacity': '0' }),
    );
    const blur = el('filter', { id: `softGlow-${uid}`, x: '-70%', y: '-70%', width: '240%', height: '240%' });
    blur.append(el('feGaussianBlur', { stdDeviation: '9', result: 'b' }));
    const merge = el('feMerge');
    merge.append(el('feMergeNode', { in: 'b' }), el('feMergeNode', { in: 'SourceGraphic' }));
    blur.append(merge);

    // The eye closes by clipping, not by drawing a lid over it. A lid painted
    // with the body gradient never matches the body underneath it and reads
    // as a disc hovering in front of the face.
    const clip = el('clipPath', { id: `eyeClip-${uid}` });
    this.clipEllipse = el('ellipse', { cx: 0, cy: -4, rx: EYE_R, ry: EYE_R });
    clip.append(this.clipEllipse);

    defs.append(grad, coreGrad, blur, clip);
    svg.append(defs);
    this.gradRef = `url(#bodyGrad-${uid})`;
    this.glowRef = `url(#softGlow-${uid})`;

    // Aura — the big soft halo behind everything.
    this.aura = el('ellipse', {
      cx: 0, cy: 0, rx: 72, ry: 72, fill: `hsl(${hue} 90% 60%)`,
      opacity: 0.18, filter: `url(#softGlow-${uid})`,
    });
    svg.append(this.aura);

    // Listening ring.
    this.ring = el('circle', {
      cx: 0, cy: 0, r: 58, fill: 'none',
      stroke: `hsl(${hue} 95% 72%)`, 'stroke-width': 1.6, opacity: 0,
    });
    svg.append(this.ring);

    // Trailing wisps below the body.
    this.wispGroup = el('g', { opacity: 0.75 });
    this.wisps = [];
    for (let i = 0; i < form.wisps; i++) {
      const w = el('path', {
        d: '', fill: 'none', stroke: `hsl(${hue} 80% 62%)`,
        'stroke-width': 3 - i * 0.3, 'stroke-linecap': 'round',
        opacity: 0.5 - i * 0.07,
      });
      this.wisps.push(w);
      this.wispGroup.append(w);
    }
    svg.append(this.wispGroup);

    // The body group — everything that bobs and breathes together.
    this.bodyGroup = el('g');

    // Antennae.
    this.antennae = [];
    for (const side of [-1, 1]) {
      const g = el('g');
      const stalk = el('path', {
        d: '', fill: 'none', stroke: `hsl(${hue} 70% 46%)`,
        'stroke-width': 3, 'stroke-linecap': 'round',
      });
      const bulb = el('circle', {
        cx: 0, cy: 0, r: 5.5, fill: `hsl(${accent} 100% 72%)`, filter: `url(#softGlow-${uid})`,
      });
      g.append(stalk, bulb);
      this.antennae.push({ g, stalk, bulb, side });
      this.bodyGroup.append(g);
    }

    // Body.
    this.body = el('path', { d: form.body, fill: `url(#bodyGrad-${uid})` });
    this.bodyGroup.append(this.body);

    // Inner core glow.
    this.core = el('circle', { cx: 0, cy: 4, r: 30, fill: `url(#coreGrad-${uid})` });
    this.bodyGroup.append(this.core);

    // Eye: white, iris, pupil, highlight, plus a lid that closes over it.
    this.eyeGroup = el('g');
    this.eyeWhite = el('ellipse', { cx: 0, cy: -4, rx: EYE_R, ry: EYE_R, fill: '#f7fbff' });
    this.iris = el('circle', { cx: 0, cy: -4, r: EYE_R * 0.59, fill: `hsl(${(hue + 200) % 360} 68% 28%)` });
    this.pupil = el('circle', { cx: 0, cy: -4, r: EYE_R * 0.30, fill: '#07111c' });
    this.shine = el('circle', { cx: -6, cy: -12, r: EYE_R * 0.22, fill: '#fff', opacity: 0.9 });
    this.shine2 = el('circle', { cx: 7, cy: 3, r: EYE_R * 0.11, fill: '#fff', opacity: 0.45 });
    // Iris and highlights live inside the clip so they squash with the eye.
    this.eyeInner = el('g', { 'clip-path': `url(#eyeClip-${uid})` });
    this.eyeInner.append(this.iris, this.pupil, this.shine, this.shine2);
    this.eyeGroup.append(this.eyeWhite, this.eyeInner);
    this.bodyGroup.append(this.eyeGroup);

    // Eyebrows. Two mirrored arcs that rotate about their outer end, so the
    // inner tip rising reads as worry and the inner tip dropping reads as
    // focus. Almost all of this character's legibility comes from these.
    this.brow = el('path', {
      d: '', fill: 'none', stroke: `hsl(${(hue + 22) % 360} 58% 20%)`,
      'stroke-width': 4.6, 'stroke-linecap': 'round', opacity: 0.85,
    });
    this.bodyGroup.append(this.brow);

    // Aperture — the thing that moves when it speaks.
    this.mouth = el('path', {
      d: '', fill: `hsl(${(hue + 10) % 360} 60% 18%)`, opacity: 0.85,
    });
    this.bodyGroup.append(this.mouth);

    svg.append(this.bodyGroup);

    // Sparkle layer for happy moments.
    this.sparkleGroup = el('g');
    svg.append(this.sparkleGroup);

    this.svg = svg;
    this.hue = hue;
    this.accent = accent;
    this.mount.append(svg);
  }

  /** Rebuild when appearance settings change. */
  setPersona(persona) {
    this.persona = persona;
    this.build();
  }

  setState(state) {
    if (!STATES[state] || this.state === state) return;
    this.state = state;
    this.target = { ...STATES[state] };
    if (state === 'happy') this.burst(10);
  }

  /** Feed speech loudness, 0-1, while talking. */
  setEnvelope(v) {
    this.envelope = Math.max(0, Math.min(1, v));
  }

  burst(n = 8) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      this.sparkles.push({
        x: Math.cos(a) * 20, y: Math.sin(a) * 20,
        vx: Math.cos(a) * (0.9 + Math.random()), vy: Math.sin(a) * (0.9 + Math.random()) - 0.6,
        life: 1, node: el('circle', {
          cx: 0, cy: 0, r: 1.6 + Math.random() * 2,
          fill: `hsl(${this.accent} 100% 78%)`,
        }),
      });
      this.sparkleGroup.append(this.sparkles[this.sparkles.length - 1].node);
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    let last = performance.now();
    const frame = (now) => {
      if (!this.running) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      this.tick(dt);
      this._raf = requestAnimationFrame(frame);
    };
    this._raf = requestAnimationFrame(frame);
  }

  stop() {
    this.running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
  }

  tick(dt) {
    this.t += dt;
    const t = this.t;

    // Ease every channel toward its state target. Different rates per channel
    // is what keeps it from feeling like one rigid object.
    const k = (rate) => 1 - Math.pow(0.001, dt * rate);
    for (const key of Object.keys(this.target)) {
      const rate = key === 'eyeOpen' ? 2.2 : key === 'glow' ? 1.1 : 1.5;
      this.cur[key] = lerp(this.cur[key], this.target[key], k(rate));
    }
    const c = this.cur;

    // --- procedural motion ---
    const bob = Math.sin(t * 1.15) * 3.2 * c.bob + Math.sin(t * 0.47) * 1.6 * c.bob;
    const breathe = 1 + Math.sin(t * 1.9 * c.breathe) * 0.022 * c.breathe;
    const sway = Math.sin(t * 0.63) * 2.2;
    const tilt = c.lean * 14 + Math.sin(t * 0.52) * 1.4;

    // Speech envelope: real amplitude if provided, otherwise a plausible
    // syllable rhythm so the aperture never looks mechanical.
    const synth = (Math.sin(t * 17) * 0.5 + 0.5) * (Math.sin(t * 6.3) * 0.5 + 0.5);
    const env = c.speakEnv * Math.max(this.envelope, synth * 0.75);

    this.bodyGroup.setAttribute(
      'transform',
      `translate(${sway} ${bob}) rotate(${tilt}) scale(${breathe * (1 + env * 0.03)})`
    );

    // --- aura and glow ---
    const pulse = 1 + Math.sin(t * 1.4) * 0.05;
    this.aura.setAttribute('rx', (74 + env * 10) * pulse);
    this.aura.setAttribute('ry', (74 + env * 8) * pulse);
    this.aura.setAttribute('opacity', (0.14 + c.glow * 0.30).toFixed(3));
    this.aura.setAttribute('cy', bob * 0.6);
    this.core.setAttribute('r', 26 + c.glow * 9 + env * 7);
    this.body.setAttribute('filter', c.glow > 0.8 ? this.glowRef : '');

    // Desaturate via a CSS filter when concerned or asleep.
    this.svg.style.filter = c.sat < 0.98 ? `saturate(${c.sat.toFixed(2)})` : '';

    // --- listening ring ---
    if (c.ring > 0.01) {
      const phase = (t * 0.8) % 1;
      this.ring.setAttribute('r', 48 + phase * 36);
      this.ring.setAttribute('opacity', (c.ring * (1 - phase) * 0.7).toFixed(3));
      this.ring.setAttribute('stroke-width', (2.2 * (1 - phase) + 0.4).toFixed(2));
    } else {
      this.ring.setAttribute('opacity', 0);
    }

    // --- wisps: each trails the one above with a phase offset ---
    this.wisps.forEach((w, i) => {
      const ph = t * 1.3 - i * 0.42;
      const x0 = sway * 0.5 + (i - (this.wisps.length - 1) / 2) * 10;
      const amp = 6 + i * 1.2;
      const d = `M ${x0},${46 + bob * 0.4} C ${x0 + Math.sin(ph) * amp},${56 + bob * 0.3} ` +
                `${x0 + Math.sin(ph + 0.9) * amp},${65} ${x0 + Math.sin(ph + 1.7) * amp * 0.7},${75}`;
      w.setAttribute('d', d);
      w.setAttribute('opacity', ((0.5 - i * 0.07) * (0.5 + c.glow * 0.6)).toFixed(3));
    });

    // --- antennae ---
    for (const a of this.antennae) {
      const base = { x: a.side * 17, y: -40 };
      const droop = c.antenna * 26;
      const wob = Math.sin(t * 2.1 + a.side) * 4 + Math.sin(t * 0.9) * 2;
      const tip = { x: base.x + a.side * 13 + wob, y: base.y - 30 + droop };
      a.stalk.setAttribute('d',
        `M ${base.x},${base.y} Q ${base.x + a.side * 4},${base.y - 20 + droop * 0.4} ${tip.x},${tip.y}`);
      a.bulb.setAttribute('cx', tip.x);
      a.bulb.setAttribute('cy', tip.y);
      a.bulb.setAttribute('r', (4.4 + c.glow * 2 + env * 1.6).toFixed(2));
      a.bulb.setAttribute('opacity', (0.5 + c.glow * 0.5).toFixed(2));
    }

    // --- blinking ---
    this.nextBlink -= dt;
    if (this.nextBlink <= 0 && this.state !== 'asleep') {
      this.blink = 1;
      this.nextBlink = 2.4 + Math.random() * 5;
    }
    if (this.blink > 0) this.blink = Math.max(0, this.blink - dt * 7);
    const blinkCurve = Math.sin(this.blink * Math.PI);
    const open = Math.max(0.02, c.eyeOpen * (1 - blinkCurve));

    // `open` can exceed 1 (a wide-eyed listening state), so clamp before
    // deriving the lid — a negative radius is an invalid SVG attribute.
    const closed = Math.min(1, Math.max(0, 1 - open));
    this.eyeWhite.setAttribute('ry', (EYE_R * Math.min(open, 1.25)).toFixed(2));
    this.eyeWhite.setAttribute('rx', (EYE_R * (1 + closed * 0.12)).toFixed(2));
    // The lid is anchored above the eye and slides down to cover it.
    // The clip follows the white exactly, so the iris is cropped as the eye
    // narrows instead of poking out through a closed lid.
    this.clipEllipse.setAttribute('ry', (EYE_R * Math.min(open, 1.25)).toFixed(2));
    this.clipEllipse.setAttribute('rx', (EYE_R * (1 + closed * 0.12)).toFixed(2));

    // --- gaze: idle saccades, locked forward when listening ---
    this.gaze.next -= dt;
    if (this.gaze.next <= 0) {
      const wander = this.state === 'listening' ? 1.5 : this.state === 'thinking' ? 7 : 4.5;
      this.gaze.tx = (Math.random() - 0.5) * wander;
      this.gaze.ty = (Math.random() - 0.5) * wander * 0.7;
      this.gaze.next = this.state === 'thinking' ? 0.6 + Math.random() : 1.2 + Math.random() * 2.4;
    }
    this.gaze.x = lerp(this.gaze.x, this.gaze.tx, k(3));
    this.gaze.y = lerp(this.gaze.y, this.gaze.ty, k(3));
    const ex = this.gaze.x;
    const ey = -4 + c.eyeY + this.gaze.y;
    for (const n of [this.iris, this.pupil]) {
      n.setAttribute('cx', ex.toFixed(2));
      n.setAttribute('cy', ey.toFixed(2));
    }
    // The iris keeps its size; the clip crops it as the eye narrows.
    this.iris.setAttribute('r', (EYE_R * 0.59).toFixed(2));
    this.pupil.setAttribute('r', (EYE_R * 0.30 * (1 + c.glow * 0.08)).toFixed(2));
    this.shine.setAttribute('cx', (ex - EYE_R * 0.30).toFixed(2));
    this.shine.setAttribute('cy', (ey - EYE_R * 0.34).toFixed(2));
    this.shine.setAttribute('opacity', (0.9 * Math.min(open, 1)).toFixed(2));
    this.shine2.setAttribute('cx', (ex + EYE_R * 0.32).toFixed(2));
    this.shine2.setAttribute('cy', (ey + EYE_R * 0.30).toFixed(2));
    this.shine2.setAttribute('opacity', (0.45 * Math.min(open, 1)).toFixed(2));

    // --- eyebrow ---
    // One arc above the eye. browCurve arches it (up = open, negative = the
    // centre dips toward the eye, which reads as worry). browTilt raises one
    // end relative to the other, which reads as a question.
    const bw = EYE_R * 0.98;
    const by = -4 - EYE_R * 0.96 + c.browY + c.eyeY * 0.4 + this.gaze.y * 0.45;
    const bx = this.gaze.x * 0.3;
    const lY = by + c.browTilt;
    const rY = by - c.browTilt;
    const midY = by - c.browCurve * 5.2;
    this.brow.setAttribute('d',
      `M ${(bx - bw).toFixed(1)},${lY.toFixed(1)} Q ${bx.toFixed(1)},${midY.toFixed(1)} ${(bx + bw).toFixed(1)},${rY.toFixed(1)}`);
    this.brow.setAttribute('opacity', (0.55 + c.glow * 0.35).toFixed(2));

    // --- aperture ---
    const mw = 13 + env * 7;
    const mh = 1.2 + env * 9 + (this.state === 'happy' ? 3 : 0);
    const my = 26;
    const curve = this.state === 'happy' || this.state === 'speaking' ? 1 : 0.3;
    this.mouth.setAttribute('d',
      `M ${-mw},${my} Q 0,${my + mh * curve * 1.8} ${mw},${my} Q 0,${my + mh * 2.2} ${-mw},${my} Z`);
    this.mouth.setAttribute('opacity', (0.3 + env * 0.55).toFixed(2));

    // --- sparkles ---
    for (let i = this.sparkles.length - 1; i >= 0; i--) {
      const s = this.sparkles[i];
      s.life -= dt * 1.1;
      s.x += s.vx; s.y += s.vy; s.vy += 0.06;
      if (s.life <= 0) { s.node.remove(); this.sparkles.splice(i, 1); continue; }
      s.node.setAttribute('cx', s.x.toFixed(1));
      s.node.setAttribute('cy', s.y.toFixed(1));
      s.node.setAttribute('opacity', Math.max(0, s.life).toFixed(2));
    }
  }
}

/** Map a router tone onto a character state. */
export function stateForTone(tone) {
  switch (tone) {
    case 'crisis':
    case 'heavy': return 'concerned';
    case 'celebratory': return 'happy';
    case 'reflective': return 'thinking';
    default: return 'speaking';
  }
}
