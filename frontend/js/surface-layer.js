import * as THREE from "three";
import { SurfaceBuffers } from "./surface.js";

function dynamic(array, itemSize) {
  const attribute = new THREE.BufferAttribute(array, itemSize);
  attribute.setUsage(THREE.DynamicDrawUsage);
  return attribute;
}

/** Draws SurfaceBuffers. Colours arrive already lit, so the material is unlit and both sides match. */
export class SurfaceLayer {
  constructor(scene) {
    this.material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      // Push faces back so hybrid-mode edges are not half buried in them.
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
    this.buffers = null;
  }

  /** Allocates buffers for a new structure; `triangles` null means it has no surface. */
  setTopology(triangles, vertexCount) {
    this.mesh.geometry.dispose();
    const geometry = new THREE.BufferGeometry();
    this.buffers = triangles ? new SurfaceBuffers(triangles, vertexCount) : null;
    if (this.buffers) {
      geometry.setAttribute("position", dynamic(this.buffers.positions, 3));
      geometry.setAttribute("color", dynamic(this.buffers.colors, 3));
      geometry.setIndex(dynamic(this.buffers.index, 1));
    }
    geometry.setDrawRange(0, 0);
    this.mesh.geometry = geometry;
  }

  setAppearance(visible, opacity) {
    this.mesh.visible = visible && this.buffers !== null;
    const transparent = opacity < 1;
    if (transparent !== this.material.transparent) this.material.needsUpdate = true;
    this.material.transparent = transparent;
    this.material.depthWrite = !transparent;
    this.material.opacity = opacity;
  }

  update(frame, recipe, style) {
    if (!this.buffers) return;
    this.buffers.update(frame, recipe, style);
    const { geometry } = this.mesh;
    geometry.getAttribute("position").needsUpdate = true;
    geometry.getAttribute("color").needsUpdate = true;
    geometry.index.needsUpdate = true;
    geometry.setDrawRange(0, this.buffers.indexCount);
  }
}
