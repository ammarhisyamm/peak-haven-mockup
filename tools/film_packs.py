"""
Inflates the film packs (chip bag and stand-up pouch) with Blender's cloth simulation.

    python3 tools/film_packs.py     (needs the `bpy` package)

Two flat film sheets are sealed along their edges and filled with gas pressure, so folds form where
real film buckles. The result is written to src/lib/filmPacks.json as displaced grids: positions are
Int16 fractions of the pack's width, UVs are the flat sheet, so artwork is printed before filling.
"""
import base64, json, math, os
import bpy
import numpy as np

NX, NY = 56, 84
FRAMES = 50
OUT = os.path.join(os.path.dirname(__file__), "..", "src", "lib", "filmPacks.json")


def smooth(a, b, x):
    t = min(max((x - a) / (b - a), 0), 1)
    return t * t * (3 - 2 * t)


def build(kind, w, h, depth, pressure):
    """Closed shell of a front and a back sheet that share their border vertices."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    verts, faces, index = [], [], {}
    rng = np.random.default_rng(7)
    for side in (1, -1):
        for j in range(NY + 1):
            for i in range(NX + 1):
                border = i in (0, NX) or j == NY or (j == 0 and kind == "pillow")
                if side < 0 and border:
                    index[side, i, j] = index[1, i, j]
                    continue
                u, v = i / NX, j / NY
                z = 0.0 if border else side * (0.002 + 0.0012 * rng.random())
                index[side, i, j] = len(verts)
                verts.append(((u - 0.5) * w, z, v * h))
    for side in (1, -1):
        for j in range(NY):
            for i in range(NX):
                q = [index[side, i, j], index[side, i + 1, j], index[side, i + 1, j + 1], index[side, i, j + 1]]
                faces.append(q if side < 0 else q[::-1])
    if kind == "doypack":
        # Gusset: the open bottom is closed by a strip between both sheets.
        for i in range(NX):
            q = [index[1, i, 0], index[1, i + 1, 0], index[-1, i + 1, 0], index[-1, i, 0]]
            faces.append(list(dict.fromkeys(q)))
    mesh = bpy.data.meshes.new(kind)
    mesh.from_pydata(verts, [], faces)
    mesh.validate()
    obj = bpy.data.objects.new(kind, mesh)
    bpy.context.scene.collection.objects.link(obj)

    # Heat seals stay flat: pinned to a goal that lets the sides pull in while the pack fills.
    pin = obj.vertex_groups.new(name="pin")
    gas = obj.vertex_groups.new(name="gas")
    obj.shape_key_add(name="Basis")
    key = obj.shape_key_add(name="filled")
    for (side, i, j), n in index.items():
        u, v = i / NX, j / NY
        x, _, z = verts[n]
        if kind == "pillow":
            sealed = min(v, 1 - v) < 0.05
            pull = 0.955 if sealed else 1
        else:
            sealed = v > 0.87 or j == 0 or min(i, NX - i) <= 1
            pull = 0.994
        gas.add([n], 0.0 if sealed else 1.0, "REPLACE")
        if sealed:
            y = 0.0
            if kind == "doypack" and j == 0:
                y = side * depth / 2 * math.sin(math.pi * u) ** 0.8 if 0 < i < NX else 0
            else:
                y = side * 0.0006
            key.data[n].co = (x * pull, y, z if kind == "doypack" else h / 2 + (z - h / 2) * 0.965)
            pin.add([n], 1.0, "REPLACE")
    key.value = 0
    key.keyframe_insert("value", frame=1)
    key.value = 1
    key.keyframe_insert("value", frame=30)

    mod = obj.modifiers.new("cloth", "CLOTH")
    s = mod.settings
    s.quality = 12
    s.mass = 0.15
    s.tension_stiffness = s.compression_stiffness = 60
    s.shear_stiffness = 40
    s.bending_stiffness = 0.6 if kind == "pillow" else 2.5
    s.tension_damping = s.compression_damping = s.shear_damping = 20
    s.bending_damping = 2
    s.air_damping = 4
    s.vertex_group_mass = "pin"
    s.use_pressure = True
    s.uniform_pressure_force = pressure
    s.vertex_group_pressure = "gas"
    s.effector_weights.gravity = 0
    mod.collision_settings.use_collision = False
    mod.collision_settings.use_self_collision = False
    mod.point_cache.frame_end = FRAMES
    scene = bpy.context.scene
    for f in range(1, FRAMES + 1):
        scene.frame_set(f)
    done = obj.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    co = np.array([v.co[:] for v in done.vertices])

    def grid(side):
        g = np.array([[co[index[side, i, j]] for i in range(NX + 1)] for j in range(NY + 1)])
        return g[:, :, [0, 2, 1]]  # x, height, depth

    front, back = grid(1), grid(-1)
    for g in (front, back):
        for _ in range(2):  # film can't hold creases as sharp as one grid cell
            g[1:-1, 1:-1] = g[1:-1, 1:-1] * 0.5 + (g[:-2, 1:-1] + g[2:, 1:-1] + g[1:-1, :-2] + g[1:-1, 2:]) * 0.125
    if kind == "pillow":
        # Crimped heat seals.
        for g in (front, back):
            for j in range(NY + 1):
                v = min(j, NY - j) / NY
                if v < 0.05:
                    g[j, :, 2] += 0.0006 * w * math.cos(j * math.pi)
    base = min(front[:, :, 1].min(), back[:, :, 1].min())
    for g in (front, back):
        g[:, :, 1] -= base
    return front, back


def encode(g, w):
    return base64.b64encode(np.round(g / w * 20000).astype("<i2").tobytes()).decode()


PACKS = {
    "chip-bag": ("pillow", 1.8, 2.6, 0.6, 5.0),
    "pouch": ("doypack", 1.4, 2.1, 0.5, 3.0),
}


def simulate(name):
    kind, w, h, d, p = PACKS[name]
    front, back = build(kind, w, h, d, p)
    both = np.concatenate([front.reshape(-1, 3), back.reshape(-1, 3)])
    size = both.max(0) - both.min(0)
    print(name, "size", size.round(3), "wanted", (w, h, d))
    return name, {"size": [round(float(s / w), 5) for s in size], "front": encode(front, w), "back": encode(back, w)}


def main():
    packs = dict(simulate(name) for name in PACKS)
    with open(OUT, "w") as f:
        json.dump({"nx": NX, "ny": NY, "unit": 20000, "packs": packs}, f)
        f.write("\n")
    print(os.path.getsize(OUT) // 1024, "KB")


if __name__ == "__main__":
    main()
