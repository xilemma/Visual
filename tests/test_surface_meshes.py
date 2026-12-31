"""Triangle meshes for the non-convex objects, used by the browser to cut them with a hyperplane."""
from collections import Counter

import numpy as np
import pytest

from ndstudio.structures.registry import generate_structure


def _surface(key, **params):
    result = generate_structure(key, 4, params)
    assert result.mesh is not None and result.mesh["kind"] == "surface"
    return result, np.asarray(result.mesh["triangles"])


@pytest.mark.parametrize("key", ["clifford_torus", "klein_bottle"])
@pytest.mark.parametrize("res", [6, 24, 33])
def test_surface_is_a_closed_manifold_made_of_grid_cells(key, res):
    result, triangles = _surface(key, resolution_u=res, resolution_v=res)
    assert triangles.shape == (2 * res * res, 3)
    assert triangles.min() >= 0 and triangles.max() < len(result.points)
    # Closed surface: every undirected triangle edge is shared by exactly two triangles.
    uses = Counter()
    for a, b, c in triangles:
        for p, q in ((a, b), (b, c), (c, a)):
            uses[(min(p, q), max(p, q))] += 1
    assert set(uses.values()) == {2}
    # Euler characteristic: torus and Klein bottle both have V - E + F = 0.
    assert len(result.points) - len(uses) + len(triangles) == 0


@pytest.mark.parametrize("key", ["clifford_torus", "klein_bottle"])
def test_triangles_contain_every_grid_edge(key):
    result, triangles = _surface(key, resolution_u=12, resolution_v=10)
    in_triangles = {(min(p, q), max(p, q)) for a, b, c in triangles for p, q in ((a, b), (b, c), (c, a))}
    assert {tuple(edge) for edge in result.edges} <= in_triangles


def test_triangle_edges_are_short_so_the_seam_is_stitched_correctly():
    # A wrongly twisted Klein seam would join distant vertices; every triangle edge must stay about one cell long.
    result, triangles = _surface("klein_bottle", resolution_u=40, resolution_v=40)
    points = result.points
    longest = max(
        np.linalg.norm(points[p] - points[q]) for a, b, c in triangles for p, q in ((a, b), (b, c), (c, a))
    )
    assert longest < 0.6


def test_hopf_fibers_are_marked_as_curves_and_resolution_can_exceed_forty():
    assert generate_structure("hopf_fibration", 4, {}).mesh == {"kind": "curve"}
    big = generate_structure("clifford_torus", 4, {"resolution_u": 80, "resolution_v": 80})
    assert big.points.shape == (6400, 4)
    with pytest.raises(ValueError):
        generate_structure("clifford_torus", 4, {"resolution_u": 81})


@pytest.mark.parametrize("key, flipped", [("clifford_torus", False), ("klein_bottle", True)])
def test_mesh_parameters_follow_the_vertex_order(key, flipped):
    result, _ = _surface(key, resolution_u=6, resolution_v=8)
    parameters = np.asarray(result.mesh["parameters"])
    assert parameters.shape == (48, 2)
    np.testing.assert_allclose(parameters[9], [2 * np.pi / 6, 2 * np.pi / 8])
    assert bool(result.mesh.get("flip_v")) is flipped
