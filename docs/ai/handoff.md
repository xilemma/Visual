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

Updated: 2026-12-31
Branch: feat/procedural-patterns (from feat/color-fields, from feat/surface-rendering; `main` has no mesh support)
Latest code commit: the commit that last touched this file

## Current objective
Procedural patterns and spiral dynamics on the existing surface and colour-field architecture. The spec the user
sent ended mid-sentence ("Use optional per-vertex parameter data where necessary"); ask whether there was more.

## What was implemented
- Surface renderer, Phase 1 (complete, browser-checked and benchmarked).
- Voronoi and Möbius-Voronoi animated colour fields (5f11fdc, cb2e0af).
- Ten procedural patterns, intrinsic or ambient: `frontend/js/pattern-field.js`. Meshes now carry `parameters`
  (and `flip_v` for the Klein bottle). Controls, presets, detached display and `docs/ui-controls.md` updated.

## Design decisions
- A colour sampler is `sample(point, out, offset, vertex)`; the clock and settings live in SceneCore.
- Display protocol and channel are v4. Presets without the newer field keys load with defaults.
- Intrinsic spirals use the chart `z = sin u + i cos v`; ambient default plane is X-Z.
- Mosaic is Voronoi in log-polar metric; loxodromic cells use distance in the z plane. Keep them distinct.
- CPU vertex colours.

## Tests and results
- `.venv/Scripts/python.exe -m pytest -q`: 117 passed.
- `node --test tests/frontend/*.test.mjs`: 177 passed.

## Benchmark
Node 18, colour evaluation only, ms per frame at 40x40 / 80x80: harmonics and spirals under 0.4 / 1.5; mosaic
0.8 / 3.4; loxodrome worst case (587 seeds) 1.2 / 5.2; 64 seed cells 1.4 / 5.4.

Whole CPU frame with Mobius-Voronoi cells (rotating torus, Perspective; `computeFrame` plus surface update, no
wireframe or GPU time), ms per frame:

| Grid | Gradient | 2 seeds | 12 seeds | 32 seeds | 64 seeds |
|---|---|---|---|---|---|
| 40x40 | 0.3 | 0.4 | 0.6 | 1.0 | 1.6 |
| 80x80 | 1.3 | 1.3 | 2.4 | 3.8 | 6.7 |

At 144 Hz a frame is 6.9 ms, so 80x80 with 64 seeds is likely to drop below that rate; 60 Hz has ample room.

## Known issues
- Neither colour fields nor patterns have been checked in the running app. Pattern images were only rendered
  offline in Node.
- Vertex colouring limits detail: spiral and cellular patterns are blocky at the default 24x24 grid, and spiral
  centres stay unresolved at 80x80. A fragment shader is the fix if that matters; not started.
- A running server must be restarted to send mesh parameters; until then patterns use N-D space.
- Unrotated, the torus is speckled under Orthogonal axes 1-3 (+W and -W sheets z-fight).
- Older: Position controls may be confusing; browser verification of angle controls is pending.

## Exact next step
The user starts the server, generates a Clifford torus and a Klein bottle at a high resolution, and checks Surface >
Mobius-Voronoi cells and Procedural pattern during rotation.
Then decide about a fragment shader. Nothing is pushed.
