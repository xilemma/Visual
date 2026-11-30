// Runs frontend/js/slicer.js on cases computed by tests/test_halfspaces.py (SciPy oracle) and exits non-zero on any mismatch.
// Usage: node tests/frontend/slicer-oracle.mjs cases.json
import fs from "node:fs";

import { computeSection, flattenHalfspaces, transformHalfspaces } from "../../frontend/js/slicer.js";

const cases = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
let failures = 0;

for (const c of cases) {
  const hs = flattenHalfspaces(c.halfspaces);
  const rotations = c.rotations.map((r) => ({ plane: r.plane, angle: r.angle }));
  const section = computeSection(transformHalfspaces(hs, rotations, c.offset), { axes: c.axes, offset: c.offset });
  const problems = [];
  if (c.expected === null) {
    if (!section.empty) problems.push(`expected an empty section, got ${section.counts.faces} faces`);
  } else if (section.empty) {
    problems.push(`expected volume ${c.expected.volume}, got an empty section`);
  } else {
    const relative = Math.abs(section.volume - c.expected.volume) / Math.max(1e-12, c.expected.volume);
    if (relative > 1e-6) problems.push(`volume ${section.volume} vs oracle ${c.expected.volume}`);
    if (c.compareCounts) {
      if (section.counts.faces !== c.expected.faces) problems.push(`faces ${section.counts.faces} vs oracle ${c.expected.faces}`);
      if (section.counts.vertices !== c.expected.vertices) problems.push(`vertices ${section.counts.vertices} vs oracle ${c.expected.vertices}`);
    }
    // Euler's formula for a convex 3-polytope.
    const { vertices, edges, faces } = section.counts;
    if (vertices - edges + faces !== 2) problems.push(`Euler V-E+F = ${vertices - edges + faces}`);
  }
  if (problems.length) {
    failures += 1;
    console.log(`FAIL ${c.name}: ${problems.join("; ")}`);
  } else {
    console.log(`ok   ${c.name}${section.empty ? " (empty)" : `: ${section.counts.faces}F ${section.counts.edges}E ${section.counts.vertices}V vol ${section.volume.toFixed(6)}`}`);
  }
}
process.exit(failures ? 1 : 0);
