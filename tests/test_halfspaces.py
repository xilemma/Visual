"""Facet (half-space) data for convex polytopes, and the SciPy oracle that the browser slicer is checked against."""
import json
import shutil
import subprocess
from itertools import product
from pathlib import Path

import numpy as np
import pytest
from scipy.optimize import linprog
from scipy.spatial import ConvexHull, HalfspaceIntersection

from ndstudio.structures.registry import generate_structure

ROOT = Path(__file__).resolve().parent.parent

POLYTOPES = [
    ("hypercube", 4, 8), ("hypercube", 6, 12),
    ("cross_polytope", 4, 16), ("cross_polytope", 6, 64),
    ("simplex", 4, 5), ("simplex", 7, 8),
    ("24_cell", 4, 24), ("120_cell", 4, 120), ("600_cell", 4, 600),
]


def _generate(key, n):
    return generate_structure(key, n, {})


@pytest.mark.parametrize(("key", "n", "facets"), POLYTOPES)
def test_halfspaces_describe_exactly_the_vertex_hull(key, n, facets):
    result = _generate(key, n)
    hs = result.halfspaces
    normals, offsets = np.asarray(hs["normals"]), np.asarray(hs["offsets"])
    assert normals.shape == (facets, n)
    assert np.allclose(np.linalg.norm(normals, axis=1), 1.0)
    assert hs["circumradius"] == pytest.approx(np.linalg.norm(result.points, axis=1).max())

    slack = result.points @ normals.T - offsets  # every vertex satisfies every facet ...
    assert slack.max() < 1e-9
    # ... and each facet is supported by enough vertices to span an (n-1)-dimensional face.
    for k in range(facets):
        on_facet = result.points[np.abs(slack[:, k]) < 1e-9]
        assert len(on_facet) >= n
        assert np.linalg.matrix_rank(on_facet - on_facet.mean(axis=0), tol=1e-8) == n - 1


@pytest.mark.parametrize("key", ["24_cell", "120_cell", "600_cell"])
def test_regular_polytope_facets_match_qhull(key):
    result = _generate(key, 4)
    hull = ConvexHull(result.points)
    expected = np.unique(np.round(np.column_stack([hull.equations[:, :-1], -hull.equations[:, -1]]), 7), axis=0)
    got = np.unique(np.round(np.column_stack([result.halfspaces["normals"], result.halfspaces["offsets"]]), 7), axis=0)
    assert np.allclose(expected, got, atol=1e-6)


def test_24_cell_is_a_regular_polytope_with_96_edges():
    result = _generate("24_cell", 4)
    assert result.points.shape == (24, 4)
    assert len(result.edges) == 96
    assert np.allclose(np.linalg.norm(result.points, axis=1), 1.0)


def test_cross_polytope_facets_are_skipped_when_too_many():
    assert _generate("cross_polytope", 12).halfspaces is None
    assert _generate("cross_polytope", 10).halfspaces is not None


# ---- SciPy oracle: the section of a *point-transformed* polytope, independent of the half-space transform ----


def _rotate(points, plane, angle):
    i, j = plane
    c, s = np.cos(angle), np.sin(angle)
    out = points.copy()
    if i == j:
        out[:, i] = points[:, i] * (c + s)
    else:
        out[:, i] = points[:, i] * c - points[:, j] * s
        out[:, j] = points[:, i] * s + points[:, j] * c
    return out


def oracle_section(points, rotations, offset, axes):
    """Volume and face/vertex counts of conv(transformed points) cut by the subspace spanned by `axes` (others = 0)."""
    moved = points.copy()
    for plane, angle in rotations:
        moved = _rotate(moved, plane, angle)
    moved = moved + np.asarray(offset)
    hull = ConvexHull(moved)
    normals, bounds = hull.equations[:, :-1], -hull.equations[:, -1]
    A = normals[:, axes]
    norms = np.linalg.norm(A, axis=1)
    flat = norms < 1e-9
    if np.any(bounds[flat] < -1e-9):
        return None
    A, bounds, norms = A[~flat], bounds[~flat], norms[~flat]
    centre = linprog([0, 0, 0, -1], A_ub=np.column_stack([A, norms]), b_ub=bounds,
                     bounds=[(None, None)] * 3 + [(0, None)])
    if centre.status != 0 or centre.x[3] < 1e-7:
        return None
    vertices = HalfspaceIntersection(np.column_stack([A, -bounds]), centre.x[:3]).intersections
    section = ConvexHull(vertices)
    return {
        "volume": float(section.volume),
        "faces": int(len(np.unique(np.round(section.equations, 5), axis=0))),
        "vertices": int(len(np.unique(np.round(vertices, 5), axis=0))),
    }


CASES = [
    # (name, structure, dimension, rotations [(plane, angle)], offset, axes, compare counts?)
    ("tesseract w=0", "hypercube", 4, [], [0, 0, 0, 0], [0, 1, 2], True),
    ("tesseract tilted", "hypercube", 4, [((0, 3), 0.6), ((1, 3), 0.9)], [0.1, 0, -0.2, 0.15], [0, 1, 2], True),
    ("tesseract diagonal-ish", "hypercube", 4, [((0, 3), np.pi / 4), ((1, 3), 0.9553166181245093)], [0, 0, 0, 0], [0, 1, 2], False),
    ("tesseract out of slice", "hypercube", 4, [], [0, 0, 0, 3.0], [0, 1, 2], True),
    ("tesseract axis scale", "hypercube", 4, [((3, 3), 0.4), ((0, 2), 0.7)], [0, 0, 0, 0.3], [0, 1, 2], True),
    ("16-cell offset", "cross_polytope", 4, [((2, 3), 0.5)], [0, 0, 0, 0.2], [0, 1, 2], True),
    ("24-cell w=0 (cuboctahedron)", "24_cell", 4, [], [0, 0, 0, 0], [0, 1, 2], False),
    ("24-cell tilted", "24_cell", 4, [((0, 3), 0.4), ((2, 3), 0.9)], [0, 0, 0, 0.3], [0, 1, 2], True),
    ("600-cell w=0", "600_cell", 4, [], [0, 0, 0, 0], [0, 1, 2], False),
    ("600-cell tilted", "600_cell", 4, [((0, 3), 0.37), ((1, 3), 0.81), ((0, 2), 0.2)], [0.05, 0, 0, 0.1], [0, 1, 2], True),
    ("600-cell vertex-first", "600_cell", 4, [], [0, 0, 0, -0.97], [0, 1, 2], False),
    ("120-cell tilted", "120_cell", 4, [((0, 3), 0.52), ((1, 3), 0.33), ((2, 3), 0.7)], [0, 0.1, 0, 0.05], [0, 1, 2], True),
    ("120-cell other axes", "120_cell", 4, [((0, 3), 0.2)], [0, 0, 0, 0.1], [0, 2, 3], True),
    ("5-simplex in 5D", "simplex", 5, [((0, 3), 0.5), ((1, 4), 0.8)], [0.02, 0, 0, 0.01, -0.03], [0, 1, 2], True),
    ("5-cube in 5D", "hypercube", 5, [((0, 3), 0.5), ((2, 4), 0.8), ((1, 3), 0.3)], [0, 0, 0, 0.2, -0.1], [0, 1, 2], True),
    ("6-cube in 6D", "hypercube", 6, [((0, 3), 0.5), ((1, 4), 0.8), ((2, 5), 0.6), ((0, 5), 0.2)], [0, 0, 0, 0.1, 0.1, 0], [0, 1, 2], True),
    ("6-orthoplex in 6D", "cross_polytope", 6, [((0, 3), 0.5), ((1, 4), 0.8), ((2, 5), 0.6)], [0, 0, 0, 0.05, 0, 0.05], [0, 1, 2], True),
]


def _case_payload():
    payload = []
    for name, key, n, rotations, offset, axes, exact in CASES:
        result = _generate(key, n)
        hs = result.halfspaces
        expected = oracle_section(result.points, rotations, offset, axes)
        payload.append({
            "name": name,
            "halfspaces": {
                "normals": np.asarray(hs["normals"]).tolist(),
                "offsets": np.asarray(hs["offsets"]).tolist(),
                "circumradius": hs["circumradius"],
            },
            "rotations": [{"plane": list(plane), "angle": float(angle)} for plane, angle in rotations],
            "offset": [float(v) for v in offset],
            "axes": axes,
            "compareCounts": exact,
            "expected": expected,
        })
    return payload


def test_oracle_reproduces_textbook_sections():
    tesseract = _generate("hypercube", 4)
    cube = oracle_section(tesseract.points, [], [0, 0, 0, 0], [0, 1, 2])
    assert cube == {"volume": pytest.approx(8.0), "faces": 6, "vertices": 8}
    cell600 = _generate("600_cell", 4)
    icosahedron = oracle_section(cell600.points, [], [0, 0, 0, -0.97], [0, 1, 2])
    assert icosahedron["faces"] == 20 and icosahedron["vertices"] == 12


@pytest.mark.skipif(shutil.which("node") is None, reason="Node.js is not installed")
def test_browser_slicer_matches_scipy_oracle(tmp_path):
    cases = tmp_path / "cases.json"
    cases.write_text(json.dumps(_case_payload()), encoding="utf-8")
    result = subprocess.run(
        ["node", str(ROOT / "tests" / "frontend" / "slicer-oracle.mjs"), str(cases)],
        cwd=ROOT, capture_output=True, text=True, timeout=180,
    )
    assert result.returncode == 0, result.stdout + result.stderr
