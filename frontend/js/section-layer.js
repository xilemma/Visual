import * as THREE from "three";

const LIGHT = new THREE.Vector3(0.4, 0.8, 0.5).normalize();
const NEUTRAL = [0.72, 0.76, 0.86];
const GROWS = [1.0, 0.52, 0.2]; // warm: the face moves outward as the hidden Position axis increases
const SHRINKS = [0.25, 0.62, 1.0]; // cool: it moves inward
const FLAT = [0.45, 0.72, 1.0];
const EDGE_COLOR = [0.9, 0.94, 1.0];
const VERTEX_COLOR = [1, 1, 1];
// Cool to warm, bright enough to read on the dark background; sampled linearly by depth.
const DEPTH_RAMP = [[0.3, 0.45, 1.0], [0.25, 0.85, 0.9], [0.6, 1.0, 0.45], [1.0, 0.85, 0.3], [1.0, 0.4, 0.4]];
const FACE_OPACITY = 0.42;

/** Colour for a slice at fraction `t` (0..1) of the stack's depth range. */
export function depthRamp(t) {
  const x = Math.min(1, Math.max(0, t)) * (DEPTH_RAMP.length - 1);
  const k = Math.min(DEPTH_RAMP.length - 2, Math.floor(x));
  const f = x - k;
  return [0, 1, 2].map((c) => DEPTH_RAMP[k][c] + (DEPTH_RAMP[k + 1][c] - DEPTH_RAMP[k][c]) * f);
}

const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const hsl = new THREE.Color();

function faceColor(face, colorBy, tint) {
  if (tint) return tint;
  if (colorBy === "flat") return FLAT;
  if (colorBy === "facet") {
    hsl.setHSL((face.facet * 0.61803398875) % 1, 0.65, 0.58);
    return [hsl.r, hsl.g, hsl.b];
  }
  // "lean": how this face slides when the slice moves through the hidden axis (signed, saturating).
  const strength = Math.tanh(2 * Math.abs(face.lean));
  return mix(NEUTRAL, face.lean >= 0 ? GROWS : SHRINKS, strength);
}

/** Grows a dynamic attribute geometrically and limits drawing to `count` items, avoiding a reallocation every frame. */
function ensureAttribute(geometry, name, itemSize, count) {
  let attribute = geometry.getAttribute(name);
  if (!attribute || attribute.count < count) {
    attribute = new THREE.BufferAttribute(new Float32Array(Math.max(64, count * 2) * itemSize), itemSize);
    attribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(name, attribute);
  }
  return attribute;
}

/**
 * Draws a slicer.js section: translucent additive faces (order independent, so overlapping faces read as brighter glass),
 * a wireframe of the section's edges and a dot per vertex. Everything is rebuilt from the section object when it changes.
 */
export class SectionLayer {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.visible = false;
    scene.add(this.group);
    this._section = null;
    this._key = null;

    this.faceGeometry = new THREE.BufferGeometry();
    this.faceMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: FACE_OPACITY,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.faceMesh = new THREE.Mesh(this.faceGeometry, this.faceMaterial);
    this.faceMesh.frustumCulled = false;

    this.edgeGeometry = new THREE.BufferGeometry();
    this.edgeObject = new THREE.LineSegments(this.edgeGeometry, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 }));
    this.edgeObject.frustumCulled = false;

    this.vertexGeometry = new THREE.BufferGeometry();
    this.vertexObject = new THREE.Points(this.vertexGeometry, new THREE.PointsMaterial({ color: 0xffffff, size: 0.06, sizeAttenuation: true }));
    this.vertexObject.frustumCulled = false;

    this.group.add(this.faceMesh, this.edgeObject, this.vertexObject);
  }

  setVisible(visible) {
    this.group.visible = visible;
  }

  /**
   * Rebuilds GPU buffers only when the section object or the display options changed.
   * `style` is per slice: { tint (rgb or null: overrides face colouring), opacity (face opacity), shiftX (spread layout) }.
   */
  update(section, options, style = {}) {
    const tint = style.tint ?? null;
    const opacity = style.opacity ?? FACE_OPACITY;
    this.group.position.x = style.shiftX ?? 0;
    const key = `${options.fill}|${options.edges}|${options.vertices}|${options.colorBy}|${tint}|${opacity}`;
    if (section === this._section && key === this._key) return;
    this._section = section;
    this._key = key;

    this.faceMaterial.opacity = opacity;
    const light = (c) => 0.45 + 0.55 * c; // pull a tint toward white so edges and dots stay legible over the faces
    const edge = tint ? tint.map(light) : EDGE_COLOR;
    this.edgeObject.material.color.setRGB(edge[0], edge[1], edge[2]);
    const dot = tint ? tint.map(light) : VERTEX_COLOR;
    this.vertexObject.material.color.setRGB(dot[0], dot[1], dot[2]);

    this.vertexObject.material.size = section.kind === "points" ? 0.12 : 0.06;
    this.faceMesh.visible = options.fill && !section.empty;
    this.edgeObject.visible = options.edges && !section.empty;
    this.vertexObject.visible = options.vertices && !section.empty;
    if (section.empty) return;

    if (options.fill) this._writeFaces(section, options.colorBy, tint);
    if (options.edges) this._writeEdges(section);
    if (options.vertices) this._writeVertices(section);
  }

  _writeFaces(section, colorBy, tint) {
    let triangleVertices = 0;
    for (const face of section.faces) triangleVertices += 3 * (face.verts.length - 2);
    const positions = ensureAttribute(this.faceGeometry, "position", 3, triangleVertices);
    const colors = ensureAttribute(this.faceGeometry, "color", 3, triangleVertices);
    const v = section.vertices;
    let out = 0;
    for (const face of section.faces) {
      const [r, g, b] = faceColor(face, colorBy, tint);
      const shade = 0.55 + 0.45 * Math.abs(face.normal[0] * LIGHT.x + face.normal[1] * LIGHT.y + face.normal[2] * LIGHT.z);
      const first = face.verts[0];
      for (let q = 1; q + 1 < face.verts.length; q++) {
        for (const index of [first, face.verts[q], face.verts[q + 1]]) {
          positions.setXYZ(out, v[3 * index], v[3 * index + 1], v[3 * index + 2]);
          colors.setXYZ(out, r * shade, g * shade, b * shade);
          out++;
        }
      }
    }
    positions.needsUpdate = true;
    colors.needsUpdate = true;
    this.faceGeometry.setDrawRange(0, triangleVertices);
  }

  _writeEdges(section) {
    const count = section.edges.length;
    const positions = ensureAttribute(this.edgeGeometry, "position", 3, count);
    const v = section.vertices;
    for (let k = 0; k < count; k++) {
      const index = section.edges[k];
      positions.setXYZ(k, v[3 * index], v[3 * index + 1], v[3 * index + 2]);
    }
    positions.needsUpdate = true;
    this.edgeGeometry.setDrawRange(0, count);
  }

  _writeVertices(section) {
    const count = section.counts.vertices;
    const positions = ensureAttribute(this.vertexGeometry, "position", 3, count);
    positions.array.set(section.vertices.subarray(0, 3 * count));
    positions.needsUpdate = true;
    this.vertexGeometry.setDrawRange(0, count);
  }
}
