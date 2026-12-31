// Procedural patterns over a surface: periodic functions of its (u, v) parameters or of a plane in N-D.
// Pure mathematics, sharing the colour-field sampler interface: sample(point, out, offset, vertex).

import { fitPlane, paletteLoop } from "./color-field.js";

export const HARMONIC_PATTERNS = Object.freeze({
  bands: "Parallel bands",
  helix: "Helical bands",
  checker: "Checkerboard",
  waves: "Intersecting waves",
  interference: "Harmonic interference",
  rosette: "Rosettes",
});
export const SPIRAL_PATTERNS = Object.freeze({
  spiral: "Logarithmic spiral",
  dual: "Dual-centre spiral",
  mosaic: "Log-polar mosaic",
  loxodrome: "Loxodromic cells",
});
export const PATTERNS = Object.freeze({ ...HARMONIC_PATTERNS, ...SPIRAL_PATTERNS });

const TAU = 2 * Math.PI;
const GOLDEN = 0.6180339887498949;
const HUES = 256;
const CORE = 0.12; // chart distance over which a spiral fades out into its centre, where it winds without limit
const REACH = 30; // loxodromic orbits run until |w| leaves [1/REACH, REACH]
const MAX_ORBIT = 24;
const EDGE_GAIN = 4;

const clamp01 = (t) => Math.min(1, Math.max(0, t));
const frac = (t) => t - Math.floor(t);
const mod = (n, m) => ((n % m) + m) % m;
/** -1 on a cell boundary, +1 well inside, from the distances to the two nearest seeds. */
const cellValue = (near, next) => 2 * clamp01((EDGE_GAIN * (next - near)) / (next + near || 1)) - 1;

// Each harmonic is a wave in [-1, 1] over angles (s, t) with flow phase p; z is the chart point, for rosettes.
const HARMONICS = {
  bands: (s, t, p, { freqM }) => Math.cos(freqM * s - p),
  helix: (s, t, p, { freqM, freqN }) => Math.cos(freqM * s + freqN * t - p),
  checker: (s, t, p, { freqM, freqN }) => Math.cos(freqM * s - p) * Math.cos(freqN * t),
  waves: (s, t, p, { freqM, freqN }) => (Math.cos(freqM * s - p) + Math.cos(freqN * t + p)) / 2,
  interference: (s, t, p, { freqM, freqN }) =>
    (Math.cos(freqM * s + freqN * t - p) + Math.cos(freqN * s - freqM * t + p) + Math.cos((freqM + freqN) * s)) / 3,
};

export class PatternField {
  constructor() {
    this._parameters = null;
    this._paletteName = "";
    this._hues = null;
    this._point = new Float64Array(0);
    this._z = [0, 0];
    this._orbit = { x: new Float64Array(0), y: new Float64Array(0), lambda: new Float64Array(0), hue: new Float64Array(0), count: 0 };
    this._value = 0;
    this._hue = 0;
  }

  /** `mesh` supplies optional per-vertex (u, v); without them, intrinsic patterns fall back to ambient ones. */
  prepare(mesh, radius, options, phases) {
    this._options = options;
    this._radius = radius || 1;
    this._parameters = options.coords === "intrinsic" ? mesh?.parameters ?? null : null;
    this._flip = Boolean(mesh?.flip_v);
    this._flow = (phases.flow ?? 0) + (options.phaseShift * Math.PI) / 180;
    this._angles = [phases.angleA, phases.angleB];
    if (options.palette !== this._paletteName) {
      this._hues = paletteLoop(options.palette, HUES);
      this._paletteName = options.palette;
    }
    if (options.pattern === "loxodrome") this._buildOrbit();
    return this;
  }

  // The ambient pattern frame turns by the field's own planes, so it is sampled at the inversely rotated point.
  _chartFromPoint(point) {
    const dimension = point.length;
    if (this._point.length !== dimension) this._point = new Float64Array(dimension);
    const p = this._point;
    for (let a = 0; a < dimension; a++) p[a] = point[a];
    const { planeA, planeB, patternPlane } = this._options;
    [planeA, planeB].forEach((plane, k) => {
      const fitted = fitPlane(plane, dimension);
      if (!fitted || !this._angles[k]) return;
      const [a, b] = fitted;
      const cos = Math.cos(this._angles[k]);
      const sin = Math.sin(this._angles[k]);
      const x = p[a];
      const y = p[b];
      p[a] = x * cos + y * sin;
      p[b] = y * cos - x * sin;
    });
    const [i, j] = fitPlane(patternPlane, dimension) ?? [0, Math.min(1, dimension - 1)];
    const scale = Math.SQRT2 / this._radius;
    this._z[0] = p[i] * scale;
    this._z[1] = p[j] * scale;
  }

  _harmonic(s, t) {
    const options = this._options;
    const [x, y] = this._z;
    if (options.pattern === "rosette") {
      this._value = Math.cos(options.freqM * Math.atan2(y, x)) * Math.cos(options.freqN * Math.PI * Math.hypot(x, y) - this._flow);
    } else {
      const wave = HARMONICS[options.pattern];
      // A Klein bottle glues (u + 2 pi, v) to (u, -v), so only waves mirrored in v close up on it.
      this._value = this._parameters && this._flip
        ? (wave(s, t, this._flow, options) + wave(s, -t, this._flow, options)) / 2
        : wave(s, t, this._flow, options);
    }
    this._hue = 0.5 + (Math.cos(s) + Math.cos(t)) / 5;
  }

  // arg(w) - k log|w| with w = z (single) or (z - a)/(z - b) (dual), a = -spread and b = +spread.
  _logPolar() {
    const { pattern, spread } = this._options;
    const [x, y] = this._z;
    if (pattern === "spiral") {
      const r = Math.hypot(x, y);
      return { angle: Math.atan2(y, x), log: Math.log(Math.max(r, 1e-6)), fade: clamp01(r / CORE) };
    }
    const toA = Math.max(Math.hypot(x + spread, y), 1e-6);
    const toB = Math.max(Math.hypot(x - spread, y), 1e-6);
    return {
      angle: Math.atan2(y, x + spread) - Math.atan2(y, x - spread),
      log: Math.log(toA / toB),
      fade: clamp01(toA / CORE) * clamp01(toB / CORE),
    };
  }

  _spiral() {
    const { freqM, twist } = this._options;
    const { angle, log, fade } = this._logPolar();
    this._value = fade * Math.cos(freqM * angle - twist * log - this._flow);
    this._hue = frac(angle / TAU);
  }

  // Cells on a staggered lattice in (arg w, log|w|): every ring is the last one scaled by `growth`.
  // Each turn holds the multiple of freqM that makes cells nearest to square; colours repeat freqM-fold.
  _mosaic() {
    const { freqM, growth, turn } = this._options;
    const { angle, log, fade } = this._logPolar();
    const step = Math.log(growth);
    const slide = (2 * this._flow) / TAU; // two rings per cycle keeps stagger and colours continuous
    const row = log / step - slide;
    const around = freqM * Math.max(1, Math.round(TAU / (step * freqM)));
    const column = (angle / TAU) * around;
    const twist = (turn * around) / 360; // each ring of seeds is rotated, in cells, so seeds travel along spirals
    const width = TAU / around;
    let near = Infinity;
    let next = Infinity;
    let cell = 0;
    for (let j = Math.floor(row) - 1; j <= Math.floor(row) + 2; j++) {
      const shift = mod(j, 2) / 2;
      const local = column - (j + slide) * twist - shift;
      const base = Math.round(local);
      for (let i = base - 1; i <= base + 1; i++) {
        const d = Math.hypot((local - i) * width, (row - j) * step);
        if (d < near) {
          next = near;
          near = d;
          cell = mod(i, freqM) + freqM * mod(j, 2);
        } else if (d < next) next = d;
      }
    }
    this._value = -1 + fade * (cellValue(near, next) + 1);
    this._hue = frac(cell * GOLDEN);
  }

  // Seeds w = growth^k e^(i k turn) on each arm, carried back to the chart by z = (a - w b) / (1 - w).
  _buildOrbit() {
    const { freqM, growth, turn, spread, weighting } = this._options;
    const orbit = this._orbit;
    const half = Math.min(MAX_ORBIT, Math.ceil(Math.log(REACH) / Math.log(growth)));
    const size = freqM * (2 * half + 1);
    if (orbit.x.length < size) for (const key of ["x", "y", "lambda", "hue"]) orbit[key] = new Float64Array(size);
    const slide = (2 * this._flow) / TAU; // seeds move two orbit steps per cycle, matching the colour period
    const whole = Math.floor(slide);
    let count = 0;
    for (let arm = 0; arm < freqM; arm++) {
      for (let k = -half; k <= half; k++) {
        const step = k + slide - whole;
        const modulus = growth ** step;
        const argument = (step * turn * Math.PI) / 180 + (TAU * arm) / freqM;
        const u = modulus * Math.cos(argument);
        const v = modulus * Math.sin(argument);
        const denominator = (1 - u) ** 2 + v ** 2;
        if (denominator < 1e-6) continue; // this seed is at infinity
        // z = -spread (1 + w) / (1 - w)
        const x = (-spread * (1 - u * u - v * v)) / denominator;
        const y = (-spread * 2 * v) / denominator;
        const scale = Math.max(1e-3, (Math.hypot(x + spread, y) * Math.hypot(x - spread, y)) / (2 * spread));
        orbit.x[count] = x;
        orbit.y[count] = y;
        orbit.lambda[count] = scale ** (-2 * weighting);
        orbit.hue[count] = frac((arm + freqM * mod(k - whole, 2)) * GOLDEN);
        count += 1;
      }
    }
    orbit.count = count;
  }

  // Mobius-Voronoi over the orbit: D = lambda |z - p|^2, so weighting 0 is ordinary Euclidean Voronoi.
  _loxodrome() {
    const { x, y, lambda, hue, count } = this._orbit;
    const [zx, zy] = this._z;
    let near = Infinity;
    let next = Infinity;
    let nearest = 0;
    for (let k = 0; k < count; k++) {
      const dx = zx - x[k];
      const dy = zy - y[k];
      const d = lambda[k] * (dx * dx + dy * dy);
      if (d < near) {
        next = near;
        near = d;
        nearest = k;
      } else if (d < next) next = d;
    }
    this._value = cellValue(Math.sqrt(near), Math.sqrt(next));
    this._hue = hue[nearest];
  }

  /** Pattern value in [-1, 1] and hue in [0, 1] at one point (for inspection and tests; allocates). */
  evaluate(point, vertex) {
    this._evaluate(point, vertex);
    return { value: this._value, hue: this._hue };
  }

  _evaluate(point, vertex) {
    let s, t;
    const uv = this._parameters?.[vertex];
    if (uv) {
      [s, t] = uv;
      this._z[0] = Math.sin(s);
      this._z[1] = Math.cos(t); // even in v, so the chart closes on a Klein bottle too
    } else {
      this._chartFromPoint(point);
      s = Math.PI * this._z[0];
      t = Math.PI * this._z[1];
    }
    const { pattern } = this._options;
    if (pattern === "spiral" || pattern === "dual") this._spiral();
    else if (pattern === "mosaic") this._mosaic();
    else if (pattern === "loxodrome") this._loxodrome();
    else this._harmonic(s, t);
  }

  sample(point, out, offset, vertex) {
    this._evaluate(point, vertex);
    const { softness, contrast } = this._options;
    const t = clamp01(0.5 + this._value / (2 * (0.05 + softness)));
    const light = 1 - contrast * (1 - t * t * (3 - 2 * t));
    const entry = 3 * (Math.floor(frac(this._hue) * HUES) % HUES);
    for (let c = 0; c < 3; c++) out[offset + c] = this._hues[entry + c] * light;
  }
}
