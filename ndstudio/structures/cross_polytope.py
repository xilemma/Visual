"""Cross-polytope (orthoplex): 2n vertices at +-e_i, edges connect all non-antipodal pairs."""
from __future__ import annotations

from itertools import product

import numpy as np

from .common import MAX_HALFSPACES, StructureResult, require_dimension, require_float_range


def generate(dimension: int, params: dict) -> StructureResult:
    n = require_dimension(dimension)
    radius = require_float_range("radius", params.get("radius", 1.0), 0.1, 10.0)

    m = 2 * n
    points = np.zeros((m, n), dtype=float)
    for i in range(n):
        points[2 * i, i] = radius
        points[2 * i + 1, i] = -radius

    edges: list[tuple[int, int]] = []
    for i in range(m):
        antipode = i ^ 1
        for j in range(i + 1, m):
            if j != antipode:
                edges.append((i, j))

    # 2^n facets, one per sign vector s: s.x <= radius. Skipped when the list is too long to slice interactively.
    halfspaces = None
    if 2**n <= MAX_HALFSPACES:
        signs = np.array(list(product((-1.0, 1.0), repeat=n)))
        halfspaces = {
            "normals": signs / np.sqrt(n),
            "offsets": np.full(2**n, radius / np.sqrt(n)),
            "circumradius": float(radius),
        }

    return StructureResult(points=points, edges=edges, meta={"num_vertices": m}, halfspaces=halfspaces)
