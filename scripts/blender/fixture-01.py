"""Neutral glTF fixture for the Hero3D import path, generated from code.

Recipe: a 4 x 4 m floor tile with its top at the origin, a flat-shaded hexagonal
column (hard edges), a smooth cylinder with sharp cap edges and a smooth sphere.
One mesh object carries three material slots, so the GLB has three primitives.
Positions are jittered by SEED. Units are metres; the exporter writes +Y up.

  blender --background --factory-startup --python scripts/blender/fixture-01.py -- public/scene-01/fixture-01.glb

The output is a local binary. Keep it under an ignored path such as public/<slug>/.
"""
import math
import random
import sys

import bmesh
import bpy
from mathutils import Matrix

BLENDER_VERSION = (5, 2)
SEED = 1

if bpy.app.version[:2] != BLENDER_VERSION:
    sys.exit(f"fixture-01 is pinned to Blender {BLENDER_VERSION[0]}.{BLENDER_VERSION[1]}, found {bpy.app.version_string}")
if "--" not in sys.argv or len(sys.argv) <= sys.argv.index("--") + 1:
    sys.exit("usage: blender --background --factory-startup --python fixture-01.py -- <output.glb>")
output = sys.argv[sys.argv.index("--") + 1]
rng = random.Random(SEED)

bpy.ops.wm.read_factory_settings(use_empty=True)


def material(name, color, metallic, roughness):
    result = bpy.data.materials.new(name)
    bsdf = result.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    return result


mesh = bpy.data.meshes.new("fixture-01")
bm = bmesh.new()


def add(geometry, slot, smooth, offset, rotation=0.0):
    faces = {face for vert in geometry["verts"] for face in vert.link_faces}
    bmesh.ops.rotate(bm, verts=geometry["verts"], cent=(0, 0, 0), matrix=Matrix.Rotation(rotation, 3, "Z"))
    bmesh.ops.translate(bm, verts=geometry["verts"], vec=offset)
    bm.normal_update()
    for face in faces:
        face.material_index = slot
        face.smooth = smooth(face)


def uv_sphere(radius, segments, rings):
    # bmesh.ops.create_uvsphere orders faces differently between runs; this keeps the GLB byte-stable.
    ring = [[bm.verts.new((radius * math.sin(math.pi * r / rings) * math.cos(2 * math.pi * s / segments),
                           radius * math.sin(math.pi * r / rings) * math.sin(2 * math.pi * s / segments),
                           radius * math.cos(math.pi * r / rings))) for s in range(segments)] for r in range(1, rings)]
    top, bottom = bm.verts.new((0, 0, radius)), bm.verts.new((0, 0, -radius))
    for s in range(segments):
        n = (s + 1) % segments
        bm.faces.new((top, ring[0][s], ring[0][n]))
        for r in range(rings - 2):
            bm.faces.new((ring[r][s], ring[r + 1][s], ring[r + 1][n], ring[r][n]))
        bm.faces.new((ring[-1][s], bottom, ring[-1][n]))
    return {"verts": [top, bottom, *(vert for row in ring for vert in row)]}


def jitter():
    return rng.uniform(-0.25, 0.25)


floor = bmesh.ops.create_cube(bm, size=1.0)
bmesh.ops.scale(bm, verts=floor["verts"], vec=(4, 4, 0.1))
add(floor, 0, lambda face: False, (0, 0, -0.05))
column = bmesh.ops.create_cone(bm, cap_ends=True, segments=6, radius1=0.3, radius2=0.3, depth=1.4)
add(column, 1, lambda face: False, (-1.1 + jitter(), -0.5 + jitter(), 0.7), rng.uniform(0, math.pi / 3))
cylinder = bmesh.ops.create_cone(bm, cap_ends=True, segments=32, radius1=0.35, radius2=0.35, depth=0.8)
# Side faces are smooth; the flat caps keep a hard edge where they meet the side.
add(cylinder, 2, lambda face: abs(face.normal.z) < 0.5, (0.9 + jitter(), -0.6 + jitter(), 0.4))
add(uv_sphere(0.4, 32, 16), 2, lambda face: True, (0.2 + jitter(), 0.9 + jitter(), 0.4))
for edge in bm.edges:
    edge.smooth = all(face.smooth for face in edge.link_faces)
bm.to_mesh(mesh)
bm.free()

for slot in (material("concrete", (0.55, 0.53, 0.5), 0.0, 0.85),
             material("steel", (0.8, 0.8, 0.82), 1.0, 0.3),
             material("ceramic", (0.78, 0.36, 0.16), 0.0, 0.4)):
    mesh.materials.append(slot)
fixture = bpy.data.objects.new("fixture-01", mesh)
bpy.context.scene.collection.objects.link(fixture)

bpy.ops.export_scene.gltf(
    filepath=output, export_format="GLB", export_yup=True, export_apply=True,
    export_normals=True, export_texcoords=False, export_tangents=False, export_vertex_color="NONE",
    export_materials="EXPORT", export_cameras=False, export_lights=False, export_extras=False,
    export_animations=False, export_skins=False, export_morph=False)
