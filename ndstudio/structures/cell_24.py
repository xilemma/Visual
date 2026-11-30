"""The regular 24-cell: 24 vertices, 96 edges, 24 octahedral cells (self-dual)."""
from __future__ import annotations

from itertools import combinations, product

import numpy as np

from .common import StructureResult, halfspaces_from_normals, require_int_range


def vertices() -> np.ndarray:
    """The 24 unit-circumradius vertices: all permutations of (+-1, +-1, 0, 0) / sqrt(2)."""
    points = []
    for i, j in combinations(range(4), 2):
        for si, sj in product((-1.0, 1.0), repeat=2):
            point = np.zeros(4)
            point[i], point[j] = si, sj
            points.append(point)
    return np.array(points) / np.sqrt(2.0)


def facet_normals() -> np.ndarray:
    """Normals of the 24 octahedral cells: the 8 axis directions and the 16 (+-1/2, +-1/2, +-1/2, +-1/2)."""
    axes = np.vstack([np.eye(4), -np.eye(4)])
    diagonals = 0.5 * np.array(list(product((-1.0, 1.0), repeat=4)))
    return np.vstack([axes, diagonals])


def generate(dimension: int, params: dict) -> StructureResult:
    require_int_range("dimension", dimension, 4, 4)
    points = vertices()

    first, second = np.triu_indices(points.shape[0], k=1)
    distances = np.linalg.norm(points[first] - points[second], axis=1)
    edge_length = float(distances.min())
    mask = np.isclose(distances, edge_length, rtol=1e-9, atol=0.0)
    edges = [(int(i), int(j)) for i, j in zip(first[mask], second[mask], strict=True)]
    assert len(edges) == 96

    return StructureResult(
        points=points,
        edges=edges,
        halfspaces=halfspaces_from_normals(facet_normals(), points),
        meta={
            "num_points": points.shape[0],
            "num_edges": len(edges),
            "circumradius": 1.0,
            "edge_length": edge_length,
            "symmetry": "F4",
            "dual": "24-cell",
        },
    )
