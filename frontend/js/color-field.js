// Colour fields over N-D surface points. Pure mathematics and palettes: no shading, mesh topology or rendering.
// A sampler is anything with sample(point, out, offset), which writes linear-light RGB for one point.

export const FIELD_MODES = ["gradient", "voronoi", "mobius", "pattern"];
export const PATTERN_COORDS = ["intrinsic", "ambient"];
export const WHOLE_FIELDS = ["seeds", "randomSeed", "freqM", "freqN"];
export const MIN_SEEDS = 2;
export const MAX_SEEDS = 64;

/** Allowed interval of every numeric field option. mu and softness are in units of radius squared, speeds in degrees/s. */
export const FIELD_LIMITS = Object.freeze({
  seeds: [MIN_SEEDS, MAX_SEEDS],
  randomSeed: [0, 999999],
  softness: [0, 1],
  lambdaMin: [0.1, 10],
  lambdaMax: [0.1, 10],
  muMin: [-2, 2],
  muMax: [-2, 2],
  speedA: [-90, 90],
  speedB: [-90, 90],
  amplitude: [0, 1],
  frequency: [0, 2],
  freqM: [1, 12],
  freqN: [0, 12],
  twist: [-12, 12],
  contrast: [0, 1],
  phaseShift: [-180, 180],
  flow: [-2, 2],
  spread: [0.1, 1.5],
  growth: [1.15, 3],
  turn: [-180, 180],
  weighting: [0, 1],
});

export const DEFAULT_FIELD = Object.freeze({
  mode: "gradient",
  seeds: 12,
  randomSeed: 1,
  softness: 0.06,
  lambdaMin: 0.6,
  lambdaMax: 1.8,
  muMin: -0.2,
  muMax: 0.2,
  palette: "spectral",
  planeA: Object.freeze([0, 2]), // seed rotation planes; null is off
  speedA: 12,
  planeB: Object.freeze([1, 3]),
  speedB: 7,
  amplitude: 0.35, // weight oscillation, Mobius mode only
  frequency: 0.15, // Hz
  pattern: "dual", // the rest apply to procedural patterns, see pattern-field.js
  coords: "intrinsic",
  patternPlane: Object.freeze([0, 2]), // ambient mode reads these two axes
  freqM: 3,
  freqN: 2,
  twist: 4,
  contrast: 0.85,
  phaseShift: 0, // degrees, added to the flow phase
  flow: 0.15, // Hz
  spread: 0.5,
  growth: 1.35,
  turn: 40, // degrees
  weighting: 0.5,
});

export const ZERO_PHASES = Object.freeze({ angleA: 0, angleB: 0, phase: 0, flow: 0 });

// Diverging scale for a signed coordinate: negative, zero, positive (sRGB).
export const COLOR_STOPS = ["#3987e5", "#a3a29c", "#e66767"];

// Cell palettes (sRGB). Smooth ones are sampled around the loop of their colours so every seed differs.
export const PALETTES = Object.freeze({
  spectral: { label: "Spectral", colors: ["#ff3b3b", "#ff9f1c", "#ffe119", "#3cd070", "#1ec8e0", "#3a6df0", "#8e4dff", "#ff4fc3"] },
  jewel: { label: "Jewel tones", colors: ["#b01030", "#1455c0", "#07804f", "#7a18c4", "#d9930d", "#008a8c", "#c0186a"] },
  pastel: { label: "Pastel", colors: ["#ffadad", "#ffd6a5", "#fdffb6", "#caffbf", "#9bf6ff", "#a0c4ff", "#bdb2ff", "#ffc6ff"] },
  contrast: { label: "High contrast", discrete: true, colors: ["#ffd400", "#1a2cff", "#ff2a2a", "#00e5a0", "#ffffff", "#7a00b8", "#ff7a00", "#00b7ff"] },
});

const GOLDEN = 0.6180339887498949;
const CANDIDATES = 8; // best-candidate sampling spreads the seeds; more gives more even spacing
const NEGLIGIBLE = 40; // exp(-40) cannot change a colour
const HARD_TEMPERATURE = 1e-9;
const TAU = 2 * Math.PI;
const LUT_STEPS = 512;

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const srgb = (hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255);

/** Linear RGB of the point `t` in [0, 1] of the way along sRGB `stops`, interpolating in sRGB. */
function along(stops, t, out, offset) {
  const x = t * (stops.length - 1);
  const k = Math.min(stops.length - 2, Math.floor(x));
  for (let c = 0; c < 3; c++) out[offset + c] = toLinear(stops[k][c] + (stops[k + 1][c] - stops[k][c]) * (x - k));
}

const COLOR_LUT = (() => {
  const stops = COLOR_STOPS.map(srgb);
  const lut = new Float32Array((LUT_STEPS + 1) * 3);
  for (let i = 0; i <= LUT_STEPS; i++) along(stops, i / LUT_STEPS, lut, 3 * i);
  return lut;
})();

/** The fourth axis (W) when there is one, otherwise the last axis. */
export const defaultColorAxis = (dimension) => Math.max(0, Math.min(3, dimension - 1));

/** The coordinate-gradient mode: one axis on a diverging scale fixed at +/- radius. */
export function gradientSampler(dimension, colorAxis, radius) {
  const axis = colorAxis != null && colorAxis < dimension ? colorAxis : defaultColorAxis(dimension);
  return {
    sample(point, out, offset) {
      const t = Math.min(1, Math.max(-1, point[axis] / radius));
      const entry = 3 * Math.round(((t + 1) / 2) * LUT_STEPS);
      for (let c = 0; c < 3; c++) out[offset + c] = COLOR_LUT[entry + c];
    },
  };
}

/** Linear RGB of seed `index`; independent of how many seeds there are. */
export function seedColor(name, index, out = [0, 0, 0], offset = 0) {
  const palette = PALETTES[name] ?? PALETTES[DEFAULT_FIELD.palette];
  const stops = palette.colors.map(srgb);
  if (palette.discrete) {
    const color = stops[index % stops.length];
    for (let c = 0; c < 3; c++) out[offset + c] = toLinear(color[c]);
  } else {
    along([...stops, stops[0]], (index * GOLDEN) % 1, out, offset);
  }
  return out;
}

/** `steps` linear-light RGB entries once round a palette's colours, for hues that wrap. */
export function paletteLoop(name, steps) {
  const colors = (PALETTES[name] ?? PALETTES[DEFAULT_FIELD.palette]).colors.map(srgb);
  const stops = [...colors, colors[0]];
  const loop = new Float32Array(steps * 3);
  for (let i = 0; i < steps; i++) along(stops, i / steps, loop, 3 * i);
  return loop;
}

/** mulberry32: a small reproducible generator of numbers in [0, 1). */
export function randomStream(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Seeds picked from the mesh's own vertices, each the farthest of a few random candidates from those already chosen.
 * Asking for more seeds keeps the earlier ones. Each also gets fixed draws for its two weights and oscillation phase.
 */
export function makeSeeds(vertices, count, randomSeed) {
  const random = randomStream(randomSeed);
  const dimension = vertices[0].length;
  const seeds = [];
  for (let i = 0; i < count; i++) {
    let best = null;
    let bestDistance = -1;
    for (let k = 0; k < CANDIDATES; k++) {
      const candidate = vertices[Math.floor(random() * vertices.length)];
      let nearest = Infinity;
      for (const seed of seeds) {
        let d = 0;
        for (let a = 0; a < dimension; a++) d += (candidate[a] - seed.position[a]) ** 2;
        nearest = Math.min(nearest, d);
      }
      if (nearest > bestDistance) {
        best = candidate;
        bestDistance = nearest;
      }
    }
    seeds.push({ position: best.slice(), lambdaDraw: random(), muDraw: random(), phase: TAU * random() });
  }
  return seeds;
}

const clampTo = (value, [low, high], fallback) => (Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : fallback);

/** A copy of `options` with every number finite and in range, so evaluation cannot produce NaN or overflow. */
export function sanitizeField(options) {
  const field = { ...DEFAULT_FIELD, ...options };
  for (const [name, limits] of Object.entries(FIELD_LIMITS)) field[name] = clampTo(Number(field[name]), limits, DEFAULT_FIELD[name]);
  for (const name of WHOLE_FIELDS) field[name] = Math.round(field[name]);
  if (!PATTERN_COORDS.includes(field.coords)) field.coords = DEFAULT_FIELD.coords;
  if (!FIELD_MODES.includes(field.mode)) field.mode = DEFAULT_FIELD.mode;
  if (!Object.hasOwn(PALETTES, field.palette)) field.palette = DEFAULT_FIELD.palette;
  return field;
}

/** `plane` if it names two different axes of an N-D space, otherwise null. */
export function fitPlane(plane, dimension) {
  if (!Array.isArray(plane) || plane.length !== 2) return null;
  const [i, j] = plane;
  const valid = (axis) => Number.isInteger(axis) && axis >= 0 && axis < dimension;
  return valid(i) && valid(j) && i !== j ? [i, j] : null;
}

/** Field animation after `dt` seconds, with every phase kept in [0, 2 pi). */
export function advancePhases(phases, options, dt) {
  const wrap = (angle) => ((angle % TAU) + TAU) % TAU;
  return {
    angleA: wrap(phases.angleA + (options.speedA * Math.PI * dt) / 180),
    angleB: wrap(phases.angleB + (options.speedB * Math.PI * dt) / 180),
    phase: wrap(phases.phase + TAU * options.frequency * dt),
    flow: wrap((phases.flow ?? 0) + TAU * options.flow * dt),
  };
}

/**
 * Mobius-Voronoi cells: D_i(x) = lambda_i |x - p_i|^2 - mu_i, blended by softmax(-D / T). Voronoi mode fixes
 * lambda = 1 and mu = 0. Arrays are reused between frames; call prepare() once per frame, then sample() per point.
 */
export class CellField {
  constructor() {
    this.count = 0;
    this.dimension = 0;
    this.temperature = 0;
    this._seeds = [];
    this._seedKey = "";
    this._vertices = null;
    this._paletteKey = "";
    this._positions = new Float64Array(0);
    this._lambda = new Float64Array(MAX_SEEDS);
    this._mu = new Float64Array(MAX_SEEDS);
    this._distance = new Float64Array(MAX_SEEDS);
    this._colors = new Float64Array(MAX_SEEDS * 3);
  }

  /** `vertices` are the mesh's untransformed points; `radius` sets the scale of mu and T. */
  prepare(vertices, radius, options, phases = ZERO_PHASES) {
    const field = sanitizeField(options);
    const count = field.seeds;
    const dimension = vertices[0].length;
    const seedKey = `${count}/${field.randomSeed}`;
    if (vertices !== this._vertices || seedKey !== this._seedKey) {
      this._seeds = makeSeeds(vertices, count, field.randomSeed);
      this._vertices = vertices;
      this._seedKey = seedKey;
    }
    const paletteKey = `${field.palette}/${count}`;
    if (paletteKey !== this._paletteKey) {
      for (let i = 0; i < count; i++) seedColor(field.palette, i, this._colors, 3 * i);
      this._paletteKey = paletteKey;
    }
    this.count = count;
    this.dimension = dimension;
    if (this._positions.length < count * dimension) this._positions = new Float64Array(count * dimension);
    this._moveSeeds(field, phases);
    this._weigh(field, radius * radius, phases.phase);
    this.temperature = field.softness * radius * radius;
    return this;
  }

  // Seeds turn about the origin in their own planes, independently of whatever the manifold is doing.
  _moveSeeds(field, phases) {
    const positions = this._positions;
    const dimension = this.dimension;
    for (let i = 0; i < this.count; i++) positions.set(this._seeds[i].position, i * dimension);
    for (const [plane, angle] of [[field.planeA, phases.angleA], [field.planeB, phases.angleB]]) {
      const fitted = fitPlane(plane, dimension);
      if (!fitted || !angle) continue;
      const [a, b] = fitted;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      for (let base = 0; base < this.count * dimension; base += dimension) {
        const x = positions[base + a];
        const y = positions[base + b];
        positions[base + a] = x * cos - y * sin;
        positions[base + b] = x * sin + y * cos;
      }
    }
  }

  // lambda is log-uniform and oscillates by a factor, so it stays positive; mu swings by a share of its range.
  _weigh(field, scale, phase) {
    const mobius = field.mode === "mobius";
    const { lambdaMin, lambdaMax, muMin, muMax, amplitude } = field;
    for (let i = 0; i < this.count; i++) {
      const seed = this._seeds[i];
      if (!mobius) {
        this._lambda[i] = 1;
        this._mu[i] = 0;
        continue;
      }
      const turn = phase + seed.phase;
      this._lambda[i] = lambdaMin * (lambdaMax / lambdaMin) ** seed.lambdaDraw * Math.exp(amplitude * Math.sin(turn));
      this._mu[i] = scale * (muMin + (muMax - muMin) * (seed.muDraw + (amplitude / 2) * Math.cos(turn)));
    }
  }

  /** Fills the distance array for `point` and returns the index of the nearest seed (lowest index on ties). */
  _measure(point) {
    const positions = this._positions;
    const dimension = this.dimension;
    const distance = this._distance;
    let nearest = 0;
    let minimum = Infinity;
    for (let i = 0, base = 0; i < this.count; i++, base += dimension) {
      let squared = 0;
      for (let a = 0; a < dimension; a++) {
        const delta = point[a] - positions[base + a];
        squared += delta * delta;
      }
      const d = this._lambda[i] * squared - this._mu[i];
      distance[i] = d;
      if (d < minimum) {
        minimum = d;
        nearest = i;
      }
    }
    return nearest;
  }

  /** Blend weight of seed `i` before normalisation; `nearest` comes from _measure. Always 1 for the nearest seed. */
  _weight(i, nearest) {
    const minimum = this._distance[nearest];
    if (i === nearest) return 1;
    if (!(this.temperature > HARD_TEMPERATURE) || !Number.isFinite(minimum)) return 0;
    const exponent = (this._distance[i] - minimum) / this.temperature;
    return exponent < NEGLIGIBLE ? Math.exp(-exponent) : 0;
  }

  sample(point, out, offset) {
    const colors = this._colors;
    const nearest = this._measure(point);
    let red = 0, green = 0, blue = 0, total = 0;
    for (let i = 0; i < this.count; i++) {
      const w = this._weight(i, nearest);
      if (w === 0) continue;
      red += w * colors[3 * i];
      green += w * colors[3 * i + 1];
      blue += w * colors[3 * i + 2];
      total += w;
    }
    out[offset] = red / total;
    out[offset + 1] = green / total;
    out[offset + 2] = blue / total;
  }

  /** Normalised blend weights at `point`, one per seed (for inspection; allocates). */
  weights(point) {
    const nearest = this._measure(point);
    const weights = Array.from({ length: this.count }, (_, i) => this._weight(i, nearest));
    const total = weights.reduce((sum, w) => sum + w, 0);
    return weights.map((w) => w / total);
  }

  /** Current seed positions and weights (for inspection; allocates). */
  seeds() {
    return Array.from({ length: this.count }, (_, i) => ({
      position: [...this._positions.subarray(i * this.dimension, (i + 1) * this.dimension)],
      lambda: this._lambda[i],
      mu: this._mu[i],
    }));
  }
}
