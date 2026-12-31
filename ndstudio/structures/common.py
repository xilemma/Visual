"""Shared helpers and result type for structure generators."""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

# Hard server-side caps, enforced regardless of what a client requests.
MAX_DIMENSION = 12
MIN_DIMENSION = 2
MAX_POINTS = 2000
MAX_ITERATIONS = 500


# Largest facet list the browser slicer is expected to handle interactively.
MAX_HALFSPACES = 1024


@dataclass
class StructureResult:
    points: np.ndarray
    edges: list[tuple[int, int]] | None = None
    labels: list[int] | None = None
    meta: dict = field(default_factory=dict)
    # Convex polytopes only: {"normals": (m, n), "offsets": (m,), "circumradius": float} describing
    # {x : normals @ x <= offsets} with unit normals, centered on the origin. Used for exact cross-sections.
    halfspaces: dict | None = None
    # Surfaces and curves: {"kind": "surface", "triangles": [(i, j, k), ...]} (sliced into curves) or {"kind": "curve"}
    # (the edge graph itself is sliced, giving points). Used for exact cross-sections of non-convex objects.
    mesh: dict | None = None


def halfspaces_from_normals(normals: np.ndarray, points: np.ndarray) -> dict:
    """H-representation of conv(points) when the (outward) facet normal directions are already known.

    Each offset is the support function of the vertices along its normal, so the result is exact for any
    polytope whose facet normals are `normals` -- no hull computation needed.
    """
    unit = np.asarray(normals, dtype=float)
    unit = unit / np.linalg.norm(unit, axis=1, keepdims=True)
    offsets = (np.asarray(points, dtype=float) @ unit.T).max(axis=0)
    return {
        "normals": unit,
        "offsets": offsets,
        "circumradius": float(np.linalg.norm(points, axis=1).max()),
    }


def get_rng(seed: int | None) -> np.random.Generator:
    return np.random.default_rng(int(seed) if seed is not None else 0)


def require_int_range(name: str, value: int, lo: int, hi: int) -> int:
    value = int(value)
    if not (lo <= value <= hi):
        raise ValueError(f"'{name}' must be an integer between {lo} and {hi} (got {value})")
    return value


def require_float_range(name: str, value: float, lo: float, hi: float) -> float:
    value = float(value)
    if not (lo <= value <= hi):
        raise ValueError(f"'{name}' must be a number between {lo} and {hi} (got {value})")
    return value


def require_dimension(value: int, lo: int = 4, hi: int = MAX_DIMENSION) -> int:
    return require_int_range("dimension", value, lo, hi)


def require_num_points(value: int, lo: int = 1, hi: int = MAX_POINTS) -> int:
    return require_int_range("num_points", value, lo, hi)


def grid_mesh_edges(
    res_u: int, res_v: int, wrap_u: bool = True, wrap_v: bool = True
) -> list[tuple[int, int]]:
    """Edges of a res_u x res_v rectangular grid, row-major indexed as i*res_v+j.
    wrap_u/wrap_v connect the last row/column back to the first, closing that axis into a ring."""
    edges: set[tuple[int, int]] = set()

    def idx(i: int, j: int) -> int:
        return i * res_v + j

    for i in range(res_u):
        for j in range(res_v):
            a = idx(i, j)
            if i + 1 < res_u:
                edges.add((a, idx(i + 1, j)))
            elif wrap_u:
                edges.add((min(a, idx(0, j)), max(a, idx(0, j))))
            if j + 1 < res_v:
                edges.add((a, idx(i, j + 1)))
            elif wrap_v:
                edges.add((min(a, idx(i, 0)), max(a, idx(i, 0))))
    return sorted(edges)


def grid_mesh_triangles(
    res_u: int, res_v: int, wrap_u: bool = True, wrap_v: bool = True
) -> list[tuple[int, int, int]]:
    """Two triangles per cell of a res_u x res_v grid indexed i*res_v+j; wrap_u/wrap_v close the last row/column."""
    triangles: list[tuple[int, int, int]] = []
    for i in range(res_u if wrap_u else res_u - 1):
        for j in range(res_v if wrap_v else res_v - 1):
            i2, j2 = (i + 1) % res_u, (j + 1) % res_v
            a, b, c, d = i * res_v + j, i2 * res_v + j, i2 * res_v + j2, i * res_v + j2
            triangles.extend([(a, b, c), (a, c, d)])
    return triangles


def grid_parameters(res_u: int, res_v: int) -> list[list[float]]:
    """(u, v) angles of each grid vertex, in the same order as the grid meshes."""
    return [[2 * np.pi * i / res_u, 2 * np.pi * j / res_v] for i in range(res_u) for j in range(res_v)]


def twisted_grid_mesh_triangles(res_u: int, res_v: int) -> list[tuple[int, int, int]]:
    """Triangles for the Klein-bottle grid, whose u seam joins (res_u-1, j) to (0, -j mod res_v)."""
    triangles = grid_mesh_triangles(res_u, res_v, wrap_u=False, wrap_v=True)
    last = res_u - 1
    for j in range(res_v):
        j2 = (j + 1) % res_v
        a, b = last * res_v + j, last * res_v + j2
        c, d = (-j2) % res_v, (-j) % res_v  # ring 0 runs the other way across the seam
        triangles.extend([(a, b, c), (a, c, d)])
    return triangles


def twisted_grid_mesh_edges(res_u: int, res_v: int) -> list[tuple[int, int]]:
    """Edges for a closed Klein-bottle parameter grid.

    The v direction wraps normally. The u seam uses the Klein identification
    ``(2*pi, v) ~ (0, -v)``, so vertex ``(res_u-1, j)`` connects to
    ``(0, -j mod res_v)`` rather than directly back to ``(0, j)``.
    """
    edges = set(grid_mesh_edges(res_u, res_v, wrap_u=False, wrap_v=True))

    for j in range(res_v):
        last_ring = (res_u - 1) * res_v + j
        reversed_first_ring = (-j) % res_v
        edges.add((min(last_ring, reversed_first_ring), max(last_ring, reversed_first_ring)))

    return sorted(edges)
