To checkpoint an ai handoff, please provide the following information:
Current objective
What was implemented
Important design decisions
Files changed
Tests and results
Known issues
Exact next step
Latest Git commit SHA
Copilot session ID, if useful

Tell Copilot: “Read docs/ai/handoff.md and continue from the recorded next step.”

# Current Handoff

Updated: 2026-12-30
Branch: feat/surface-rendering (from exp/exact-sections; `main` has no mesh support)
Latest code commit: bac236c

## Current objective
Surface rendering, Phase 1: a reusable, dimension-independent surface renderer (smooth shading, gradient vertex
colours, Wireframe / Surface / Hybrid modes), proven on the Clifford torus. Stop there; no new surface topology.

## Increments
1. [done] `frontend/js/surface.js`: triangle filtering and vertex colouring, no Three.js, tested in Node.
2. [next] `frontend/js/surface-layer.js` and Viewer integration.
3. Controls: mode, opacity, lighting, colour axis; presets, detached display, `docs/ui-controls.md`.
4. Browser check during 4-D rotation, then benchmark at 24x24 and 80x80.

## Already present before this work
`GenerateResponse.mesh` (`{"kind": "surface", "triangles": [[i,j,k]]}`), grid triangulation with periodic seams in
`ndstudio/structures/common.py`, meshes for the Clifford torus and Klein bottle, `tests/test_surface_meshes.py`.

## Design decisions
- Default mode: Wireframe for old presets and sessions, Hybrid for newly generated surfaces.
- Colour: transformed coordinate (default W, else last axis) on a fixed +/- circumradius scale, clamped.
  Blue `#3987e5`, grey `#a3a29c`, red `#e66767`; buffers hold linear-light RGB.
- Lighting is per vertex from |normal . light| on the CPU (no scene light needed). Do not switch to interpolated
  normals: neighbouring normals can be opposite at projection folds and on one-sided surfaces.
- Buffers are indexed by original vertex and fixed in size; only the index list shrinks.
- Dropped triangles: missing vertex, corners on different sides of a projection divide, any projected edge over
  4 x radius (perspective and stereographic only), or zero area.
- Klein bottle will render because it already has triangles; allowed, not polished or verified in Phase 1.

## Tests and results
- `.venv/Scripts/python.exe -m pytest -q`: 111 passed (baseline, before changes).
- `node --test tests/frontend/*.test.mjs`: 143 passed (baseline 130).

## Known issues
- Orthogonal projection on axes 1-3 shows the torus as a doubled cylinder with overlapping +W/-W sheets. This is
  correct geometry; judge visuals under Perspective or mid-rotation.
- Transparency below 1 will have blending-order artefacts (accepted).
- Older: Position controls may be confusing; browser verification of angle controls is pending.

## Exact next step
Write `frontend/js/surface-layer.js` (modelled on `section-layer.js`): a THREE.Mesh over `SurfaceBuffers` arrays
with `MeshBasicMaterial({vertexColors, side: DoubleSide})`, polygonOffset so hybrid lines sit on top, and no depth
write when translucent. In `viewer.js`, build it in `setStructure` from `surfaceTriangles(mesh, n)` and
`circumradius(basePoints)`, update it each frame from `computeFrame`, and compose mode visibility with the
`slice.ghost` dimming in `_applySliceAppearance`. Objects without triangles keep the wireframe. Add
`surface` options with a `setSurfaceOptions` setter to `SceneCore` (so the Node `TestViewer` sees it).
