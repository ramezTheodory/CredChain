// Draws a guilloche seal (the engraved line rosettes used on banknotes and diplomas) from a document hash.
// The same hash always gives the same seal. It is an illustration only: the verdict comes from the contract.
const TAU = Math.PI * 2;
export const INK = [46, 26, 71];
export const TONES = { ink: INK, valid: [20, 104, 74], revoked: [179, 38, 30], expired: [138, 90, 0], notfound: [104, 96, 118] };
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = (t) => 1 - Math.pow(1 - t, 3);
const clamp = (t) => Math.max(0, Math.min(1, t));

// Four woven bands, from the rim inwards. Every number that shapes them is read from the hash bytes.
function bandsFor(hash) {
  const hex = hash.replace(/^0x/, "").padEnd(64, "0");
  const b = Array.from({ length: 32 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  const pick = (i, lo, hi) => lo + (b[i] % (hi - lo + 1));
  const part = (i, lo, hi) => lo + (b[i] / 255) * (hi - lo);
  return [
    { r: 0.9, amp: part(0, 0.045, 0.075), n: pick(1, 22, 46), lines: 4, m: pick(2, 2, 6), depth: part(3, 0, 0.45), phase: part(4, 0, TAU) },
    { r: part(5, 0.62, 0.68), amp: part(6, 0.13, 0.19), n: pick(7, 5, 15), lines: pick(8, 9, 14), m: pick(9, 2, 9), depth: part(10, 0.1, 0.6), phase: part(11, 0, TAU) },
    { r: part(12, 0.36, 0.44), amp: part(13, 0.1, 0.17), n: pick(14, 4, 12), lines: pick(15, 7, 11), m: pick(16, 2, 7), depth: part(17, 0, 0.6), phase: part(18, 0, TAU) },
    { r: part(19, 0.13, 0.17), amp: part(20, 0.06, 0.11), n: pick(21, 3, 8), lines: pick(22, 4, 7), m: pick(23, 2, 4), depth: part(24, 0, 0.4), phase: part(25, 0, TAU) },
  ];
}

// o: { tone, alpha, draw 0..1, flat 0..1, spin, swell, dash, bar 0..1, simple, barLabel }
function paint(ctx, size, bands, o) {
  const c = size / 2, R = c * 0.97;
  const color = (a) => `rgba(${o.tone.map(Math.round).join(",")},${a})`;
  ctx.lineJoin = "round";
  bands.forEach((band, bi) => {
    const share = clamp((o.draw * 1.45) - bi * 0.15); // the rim starts first, the centre finishes last
    if (share <= 0) return;
    const lines = o.simple ? Math.max(3, Math.ceil(band.lines / 2.5)) : band.lines;
    const steps = o.simple ? Math.max(90, band.n * 8) : Math.max(260, band.n * 14);
    const end = Math.max(1, Math.floor(steps * share));
    const amp = band.amp * (1 - o.flat) * (1 + o.swell * 0.35);
    ctx.strokeStyle = color(o.alpha * (o.simple ? 0.9 : o.dash ? 1 : 0.8));
    ctx.lineWidth = o.simple ? Math.max(0.6, size / 90) : Math.max(0.55, size / 560);
    ctx.setLineDash(o.dash ? (o.simple ? [size / 28, size / 28] : [size / 55, size / 130]) : []);
    for (let k = 0; k < lines; k++) {
      const shift = (k / lines) * TAU + band.phase + o.spin * (bi % 2 ? 1 : -1);
      ctx.beginPath();
      for (let i = 0; i <= end; i++) {
        const t = (i / steps) * TAU;
        const r = R * (band.r + amp * Math.cos(band.n * t + shift) * (1 - band.depth * (0.5 + 0.5 * Math.cos(band.m * t))));
        const a = t - Math.PI / 2;
        const x = c + r * Math.cos(a), y = c + r * Math.sin(a);
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
  });
  if (o.bar > 0) {
    ctx.save();
    ctx.translate(c, c); ctx.rotate(-Math.PI / 9);
    const h = size * (o.barLabel ? 0.13 : 0.2), w = size * 0.98;
    ctx.fillStyle = "#fff"; ctx.fillRect(-w / 2, -h / 2 - size * 0.014, w * o.bar, h + size * 0.028);
    ctx.fillStyle = color(1); ctx.fillRect(-w / 2, -h / 2, w * o.bar, h);
    if (o.barLabel && o.bar > 0.95) {
      ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.font = `700 ${size * 0.075}px Archivo, sans-serif`;
      ctx.fillText(o.barLabel, 0, size * 0.005);
    }
    ctx.restore();
  }
}

function fit(canvas) {
  const size = canvas.clientWidth || Number(canvas.getAttribute("width")) || 64;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const px = Math.round(size * dpr);
  if (canvas.width !== px || canvas.height !== px) { canvas.width = px; canvas.height = px; }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);
  return [ctx, size];
}

const still = { alpha: 1, draw: 1, flat: 0, spin: 0, swell: 0, dash: false, bar: 0 };

// A small, motionless seal for lists.
export function stampSeal(canvas, hash, status = "ink") {
  const [ctx, size] = fit(canvas);
  paint(ctx, size, bandsFor(hash), { ...still, tone: TONES[status], dash: status === "expired", bar: status === "revoked" ? 1 : 0, simple: size < 130 });
}
// Paints every <canvas data-seal="0x…" data-status="valid"> inside root.
export function stampAll(root) {
  root.querySelectorAll("canvas[data-seal]").forEach((c) => stampSeal(c, c.dataset.seal, c.dataset.status || "ink"));
}

// The large animated seal.
export class Seal {
  bands = null; // the document's bands, or null while the seal is blank
  o = { ...still, tone: INK };
  swell = 0;
  eager = false;
  spin = 0;
  run = 0;
  last = 0;

  constructor(canvas, { idleHash, idleAlpha = 0.6 }) {
    this.canvas = canvas;
    this.idle = bandsFor(idleHash);
    this.idleAlpha = idleAlpha;
  }
  // Begins the idle drift and keeps the seal sharp when its size or the font changes. Call once.
  start() {
    this.observer = new ResizeObserver(() => this.render());
    this.observer.observe(this.canvas);
    void document.fonts?.ready.then(() => this.render());
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }
  // While no document is loaded the blank rosette drifts slowly; it swells when a file is dragged over it.
  loop(now) {
    requestAnimationFrame(this.loop);
    if (this.bands || reduced() || !this.canvas.offsetParent || now - this.last < 32) return;
    const dt = Math.min(100, now - this.last); this.last = now;
    this.swell += ((this.eager ? 1 : 0) - this.swell) * 0.14;
    this.spin += dt * (0.00016 + this.swell * 0.0022);
    this.render();
  }
  hover(on) { this.eager = on; if (reduced()) { this.swell = on ? 1 : 0; this.render(); } }
  render() {
    if (!this.canvas.clientWidth) return;
    const [ctx, size] = fit(this.canvas);
    if (this.bands) paint(ctx, size, this.bands, this.o);
    else paint(ctx, size, this.idle, { ...still, tone: INK, alpha: this.idleAlpha + this.swell * 0.4, spin: this.spin, swell: this.swell });
  }
  // Runs step(0..1) over ms. A newer animation on the same seal cancels this one.
  animate(ms, step) {
    const id = ++this.run;
    if (reduced() || document.hidden) { step(1); this.render(); return Promise.resolve(); }
    return new Promise((done) => {
      const start = performance.now();
      const tick = (now) => {
        if (id !== this.run) return done();
        const t = clamp((now - start) / ms);
        step(t); this.render();
        t < 1 ? requestAnimationFrame(tick) : done();
      };
      requestAnimationFrame(tick);
    });
  }
  // Draw a hash's seal in plain ink. The colour comes later, with the contract's answer.
  draw(hash, ms = 1300) {
    this.bands = bandsFor(hash); this.eager = false; this.swell = 0;
    this.o = { ...still, tone: INK, draw: 0 };
    return this.animate(ms, (t) => { this.o.draw = t * t * (3 - 2 * t); });
  }
  settle(status) {
    const to = TONES[status], o = this.o;
    o.draw = 1; o.dash = status === "expired";
    if (status === "notfound") { // the threads come loose and only bare rings remain
      return this.animate(900, (t) => { const e = ease(t); o.tone = INK.map((v, i) => v + (to[i] - v) * e); o.flat = e; o.alpha = 1 - 0.72 * e; });
    }
    if (status === "revoked") o.barLabel = "Revoked";
    return this.animate(status === "revoked" ? 520 : 600, (t) => {
      const e = ease(t);
      o.tone = INK.map((v, i) => v + (to[i] - v) * e);
      if (status === "revoked") o.bar = e;
    });
  }
  reset() { this.run++; this.bands = null; this.o = { ...still, tone: INK }; this.render(); }
}
