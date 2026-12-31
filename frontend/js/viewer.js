import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { SceneCore } from "./scene-core.js";
import { SectionLayer, depthRamp } from "./section-layer.js";
import { SurfaceLayer } from "./surface-layer.js";

const PALETTE = [
  [0.36, 0.64, 0.98],
  [0.98, 0.55, 0.36],
  [0.42, 0.94, 0.55],
  [0.83, 0.46, 0.98],
  [0.98, 0.87, 0.36],
  [0.36, 0.93, 0.93],
];

// Matches the axis-legend swatch colors in index.html/style.css.
const AXIS_LENGTH = 3.2;
const AXIS_HEX = { x: "#ff6b6b", y: "#4ade80", z: "#4f8cff" };
const AXIS_RGB = { x: [1, 0.42, 0.42], y: [0.29, 0.87, 0.5], z: [0.31, 0.55, 1] };

function makeAxisLabelSprite(text, color) {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  ctx.font = "bold 42px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = color;
  ctx.fillText(text, 32, 32);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true }));
  sprite.scale.set(0.5, 0.5, 1);
  return sprite;
}

/** Colored X/Y/Z lines through the origin plus a billboard letter at each positive tip. */
function buildAxisIndicators() {
  const group = new THREE.Group();

  const positions = new Float32Array([
    -AXIS_LENGTH, 0, 0, AXIS_LENGTH, 0, 0,
    0, -AXIS_LENGTH, 0, 0, AXIS_LENGTH, 0,
    0, 0, -AXIS_LENGTH, 0, 0, AXIS_LENGTH,
  ]);
  const colors = new Float32Array([
    ...AXIS_RGB.x, ...AXIS_RGB.x,
    ...AXIS_RGB.y, ...AXIS_RGB.y,
    ...AXIS_RGB.z, ...AXIS_RGB.z,
  ]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  group.add(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true })));

  const tip = AXIS_LENGTH + 0.3;
  const labelX = makeAxisLabelSprite("X", AXIS_HEX.x);
  labelX.position.set(tip, 0, 0);
  const labelY = makeAxisLabelSprite("Y", AXIS_HEX.y);
  labelY.position.set(0, tip, 0);
  const labelZ = makeAxisLabelSprite("Z", AXIS_HEX.z);
  labelZ.position.set(0, 0, tip);
  group.add(labelX, labelY, labelZ);

  return group;
}

export class Viewer extends SceneCore {
  constructor(canvas) {
    super();
    this.canvas = canvas;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b0e14);

    this.camera = new THREE.PerspectiveCamera(55, 1, 0.01, 1000);
    this.camera.position.set(2.6, 2.0, 3.4);

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;

    this.scene.add(new THREE.GridHelper(6, 12, 0x334155, 0x1b2130));
    this.scene.add(buildAxisIndicators());
    this.scene.add(new THREE.AmbientLight(0xffffff, 1.0));

    this.pointsGeometry = new THREE.BufferGeometry();
    this.pointsMaterial = new THREE.PointsMaterial({ size: 0.07, vertexColors: true, sizeAttenuation: true, transparent: true });
    this.pointsObject = new THREE.Points(this.pointsGeometry, this.pointsMaterial);
    this.scene.add(this.pointsObject);

    this.lineGeometry = new THREE.BufferGeometry();
    this.lineMaterial = new THREE.LineBasicMaterial({ color: 0x4f7cc9, transparent: true, opacity: 0.45 });
    this.lineObject = new THREE.LineSegments(this.lineGeometry, this.lineMaterial);
    this.scene.add(this.lineObject);

    this.surfaceLayer = new SurfaceLayer(this.scene);
    this.sectionLayers = []; // one per slice in the stack; created on demand

    this.baseColors = null; // Float32Array indexed by original point index, decoupled from the (possibly filtered/compacted) geometry
    this._suspended = false;
    this._raf = null;
    this._unwatchPixelRatio = null;

    this._loop = this._loop.bind(this);
    this._resize();
    new ResizeObserver(() => this._onContainerResize()).observe(canvas.parentElement);
    this._watchPixelRatio();
    this._raf = requestAnimationFrame(this._loop);
  }

  get suspended() {
    return this._suspended;
  }

  _resize() {
    const parent = this.canvas.parentElement;
    const w = parent.clientWidth || 1;
    const h = parent.clientHeight || 1;
    const pixelRatio = Math.min(window.devicePixelRatio, 2);
    if (pixelRatio !== this.renderer.getPixelRatio()) this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  _onContainerResize() {
    this._resize();
    // ResizeObserver fires after the frame's rAF callbacks, so a cleared canvas would stay blank until the next frame.
    if (!this._suspended) this.renderer.render(this.scene, this.camera);
  }

  /** Re-measures when devicePixelRatio changes without a size change (e.g. dragging the window to another monitor). */
  _watchPixelRatio() {
    this._unwatchPixelRatio?.();
    const query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const onChange = () => {
      this._onContainerResize();
      this._watchPixelRatio();
    };
    query.addEventListener("change", onChange, { once: true });
    this._unwatchPixelRatio = () => query.removeEventListener("change", onChange);
  }

  /** Stops the render loop and clock; setters still work, so this instance can keep mirroring state while another window renders. */
  suspend() {
    this._suspended = true;
    if (this._raf != null) {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
  }

  resume() {
    if (!this._suspended) return;
    this._suspended = false;
    this.resetClock();
    this._resize();
    this._raf = requestAnimationFrame(this._loop);
  }

  setStructure(points, edges, labels, halfspaces = null, mesh = null) {
    super.setStructure(points, edges, labels, halfspaces, mesh);
    this.surfaceLayer.setTopology(this.surfaceTriangles, points.length);
    this._colorFromLabels();
    this._applyAppearance();
  }

  setSliceOptions(options) {
    super.setSliceOptions(options);
    this._applyAppearance();
  }

  setSurfaceOptions(options) {
    super.setSurfaceOptions(options);
    this._applyAppearance();
  }

  /**
   * Wireframe shows points and edges, Surface only the faces, Hybrid faces and edges. While slicing, all of it dims to a
   * "shadow" behind the section (ghost = 0 hides it).
   */
  _applyAppearance() {
    const slicing = this.slice.enabled && this.sliceAvailable;
    const ghost = slicing ? this.slice.ghost : 1;
    const shown = ghost > 0.001;
    const mode = this.surfaceMode;
    this.pointsMaterial.opacity = ghost;
    this.pointsObject.visible = shown && mode === "wireframe";
    // Pale edges read against the coloured faces; the usual blue reads against the background.
    this.lineMaterial.color.setHex(mode === "hybrid" ? 0xe8ecf5 : 0x4f7cc9);
    this.lineMaterial.opacity = (mode === "hybrid" ? 0.35 : 0.45) * ghost;
    this.lineObject.visible = shown && mode !== "surface";
    this.surfaceLayer.setAppearance(shown && mode !== "wireframe", this.surface.opacity * ghost);
    if (!slicing) this._updateSections([]);
  }

  /** Shows one SectionLayer per section, growing the pool as the stack gets deeper and hiding unused layers. */
  _updateSections(sections) {
    while (this.sectionLayers.length < sections.length) this.sectionLayers.push(new SectionLayer(this.scene));
    const count = sections.length;
    const { depthColor, layout, gap } = this.slice;
    this.sectionLayers.forEach((layer, k) => {
      layer.setVisible(k < count);
      if (k >= count) return;
      layer.update(sections[k], this.slice, {
        tint: depthColor ? depthRamp(count > 1 ? k / (count - 1) : 0.5) : null,
        // Many overlapping translucent slices would saturate; share the opacity budget between them.
        opacity: Math.max(0.05, 0.42 / Math.sqrt(count)),
        shiftX: layout === "spread" ? (k - (count - 1) / 2) * gap : 0,
      });
    });
  }

  getView() {
    return {
      position: this.camera.position.toArray(),
      target: this.controls.target.toArray(),
    };
  }

  setView(view) {
    if (!view) return;
    this.camera.position.fromArray(view.position);
    this.controls.target.fromArray(view.target);
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  setViewChangeListener(listener) {
    this.controls.addEventListener("change", listener);
  }

  _colorFromLabels() {
    const n = this.basePoints.length;
    const colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const label = this.labels ? this.labels[i] % PALETTE.length : 0;
      const [r, g, b] = PALETTE[label];
      colors[i * 3] = r;
      colors[i * 3 + 1] = g;
      colors[i * 3 + 2] = b;
    }
    this.baseColors = colors;
  }

  _loop(now) {
    this._raf = requestAnimationFrame(this._loop);
    const frame = this.tick(now);
    if (frame) {
      this._updateGeometry(frame.projected, frame.edges, frame.indices);
      this._updateSections(frame.sections);
      if (this.surfaceMode !== "wireframe") {
        this.surfaceLayer.update(frame, this.projectionRecipe, { ...this.surface, radius: this.surfaceRadius, field: this.colorField() });
      }
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  _updateGeometry(projected, edges, indices) {
    const n = projected.length;
    let positions = this.pointsGeometry.getAttribute("position");
    if (!positions || positions.count !== n) {
      positions = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
      this.pointsGeometry.setAttribute("position", positions);
    }
    for (let i = 0; i < n; i++) {
      positions.setXYZ(i, projected[i][0], projected[i][1], projected[i][2]);
    }
    positions.needsUpdate = true;
    this.pointsGeometry.computeBoundingSphere();
    this._writeColors(indices);

    const edgeCount = edges.length;
    if (edgeCount) {
      let linePos = this.lineGeometry.getAttribute("position");
      const needed = edgeCount * 2;
      if (!linePos || linePos.count !== needed) {
        linePos = new THREE.BufferAttribute(new Float32Array(needed * 3), 3);
        this.lineGeometry.setAttribute("position", linePos);
      }
      let k = 0;
      for (const [a, b] of edges) {
        linePos.setXYZ(k++, projected[a][0], projected[a][1], projected[a][2]);
        linePos.setXYZ(k++, projected[b][0], projected[b][1], projected[b][2]);
      }
      linePos.needsUpdate = true;
      this.lineGeometry.computeBoundingSphere();
    } else {
      this.lineGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(0), 3));
    }
  }

  /** Re-syncs the color attribute to whatever (possibly filtered/compacted) points are currently drawn. */
  _writeColors(indices) {
    const n = indices.length;
    let colors = this.pointsGeometry.getAttribute("color");
    if (!colors || colors.count !== n) {
      colors = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
      this.pointsGeometry.setAttribute("color", colors);
    }
    for (let k = 0; k < n; k++) {
      const orig = indices[k];
      colors.setXYZ(k, this.baseColors[orig * 3], this.baseColors[orig * 3 + 1], this.baseColors[orig * 3 + 2]);
    }
    colors.needsUpdate = true;
  }
}
