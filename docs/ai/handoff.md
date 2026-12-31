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
Latest code commit: 4811b4a; increment 3 is c28d679, increment 2 is 698787d

## Current objective
Surface rendering, Phase 1: a reusable, dimension-independent surface renderer (smooth shading, gradient vertex
colours, Wireframe / Surface / Hybrid modes), proven on the Clifford torus. Stop there; no new surface topology.

## Increments
1. [done] `frontend/js/surface.js`: triangle filtering and vertex colouring, no Three.js, tested in Node.
2. [done] `frontend/js/surface-layer.js` and Viewer integration (698787d).
3. [done] Controls: mode, opacity, lighting, colour axis; presets, detached display, `docs/ui-controls.md`.
4. [done] Browser check during 4-D rotation and benchmark. Phase 1 is complete.

## Already present before this work
`GenerateResponse.mesh` (`{"kind": "surface", "triangles": [[i,j,k]]}`), grid triangulation with periodic seams in
`ndstudio/structures/common.py`, meshes for the Clifford torus and Klein bottle, `tests/test_surface_meshes.py`.

## Design decisions
- Default mode: Wireframe for old presets and sessions; Hybrid when a surface replaces a non-surface on Generate;
  between surfaces the current mode is kept.
- Display protocol and channel are v3 (added `setSurfaceOptions`), so stale detached windows cannot attach.
- Colour: transformed coordinate (default W, else last axis) on a fixed +/- circumradius scale, clamped.
  Blue `#3987e5`, grey `#a3a29c`, red `#e66767`; buffers hold linear-light RGB.
- Lighting is per vertex from |normal . light| on the CPU (no scene light needed). Do not switch to interpolated
  normals: neighbouring normals can be opposite at projection folds and on one-sided surfaces.
- Buffers are indexed by original vertex and fixed in size; only the index list shrinks.
- Dropped triangles: missing vertex, corners on different sides of a projection divide, any projected edge over
  4 x radius (perspective and stereographic only), or zero area.
- Klein bottle will render because it already has triangles; allowed, not polished or verified in Phase 1.

## Tests and results
- `.venv/Scripts/python.exe -m pytest -q`: 113 passed (no Python changes on this branch).
- `node --test tests/frontend/*.test.mjs`: 150 passed (baseline 130).

## Browser verification
Headless Chrome on an NVIDIA RTX 4070 Laptop, no console errors.
- 24x24: smooth gradients and closed seams under Perspective and mid-rotation; all three modes and translucency work.
- All 1152 faces drawn under Orthogonal and Perspective; Stereographic drops the oversized faces near the pole.
- 4 s of continuous X-W rotation: 144 fps (vsync limit), no non-finite buffer values.
- Detached display shows the surface and follows mode changes.

## Benchmark
Mean CPU milliseconds per frame, Hybrid mode, continuous X-W rotation, Perspective. All sizes held 144 fps.

| Grid | Pipeline | Wireframe update | Surface update | Draw submission |
|---|---|---|---|---|
| 24x24 | 0.15 | 0.11 | 0.12 | 0.14 |
| 40x40 | 0.15 | 0.13 | 0.18 | 0.09 |
| 80x80 (UI maximum) | 0.41 | 0.44 | 0.59 | 0.11 |

About 1.6 ms of a 6.9 ms frame at 80x80, so no optimisation was made. GPU time and slower hardware were not measured.

## Known issues
- Unrotated, the torus is speckled under Orthogonal axes 1-3 (+W and -W sheets z-fight). The user chose to start new
  surfaces turned into W: `RotationPanel.poseInto`, called from `handleGenerate`. Uncommitted, 152 frontend tests
  pass, not yet checked in a browser. Reset transforms still returns to the speckled pose.
- Transparency below 1 has blending-order artefacts (accepted).
- Older: Position controls may be confusing; browser verification of angle controls is pending.

## Exact next step
The user checks the first frame after Generate (and after a second Generate) for speckle, then the starting-pose
change is committed. Nothing is pushed. Surface topology for further objects is out of scope.
