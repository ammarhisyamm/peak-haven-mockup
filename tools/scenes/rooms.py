"""Builds the rooms of the 3D scenes and bakes their light with Cycles: python3 rooms.py OUT_DIR ROOM

The app draws a room as material x light, so one baked room works in any color. Two pictures hold the light
(half of it, sRGB): `ROOM-floor.webp` for the flat floor and `ROOM-walls.webp` for the geometry in `ROOM.glb`.
Units are product radii, the product stands at the origin, the camera looks along -Z (glTF axes).
"""
import sys, math, random
import bpy, bmesh
import numpy as np
from mathutils import Vector, Matrix
from PIL import Image

OUT, ROOM = sys.argv[1], sys.argv[2]
QUICK = len(sys.argv) > 3
FLOOR = (-9, 9, -6, 8)  # x from, x to, z from, z to: the part of the floor in the light picture
KEY = Vector((.7, -.45, .95)).normalized()  # towards the sun; same as KEY_LIGHT in the app
FLOOR_PX, WALL_PX, SAMPLES = (512, 512, 64) if QUICK else (1024, 1280, 128)

bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene
S.render.engine = 'CYCLES'
S.cycles.samples = SAMPLES
S.cycles.max_bounces = 6
R = random.Random(4)
FOOT = None  # where the floor disappears under a curved wall


def P(x, y, z):
    """App axes (y up, camera +z) to Blender axes."""
    return Vector((x, -z, y))


def add(name, mesh, color=.72, light=True):
    o = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(o)
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (color, color, color, 1)
    b.inputs['Roughness'].default_value = 1
    b.inputs['Specular IOR Level'].default_value = 0
    mesh.materials.append(m)
    if not light:
        o.visible_diffuse = o.visible_glossy = o.visible_camera = False
    return o


def from_faces(name, verts, faces, **kw):
    m = bpy.data.meshes.new(name)
    m.from_pydata([P(*v) for v in verts], [], faces)
    m.validate()
    return add(name, m, **kw)


def box(x0, x1, y0, y1, z0, z1, bevel=.03, segments=3, **kw):
    v = [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
    f = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    o = from_faces('box', v, f, **kw)
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bevel:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=bevel, segments=segments, profile=.5, affect='EDGES')
    bm.to_mesh(o.data)
    return o


def cove(z=-4.2, radius=1.2, half=13, height=13):
    """Wall with a rounded foot. The flat floor ends where the curve starts."""
    global FOOT
    FOOT = z + radius
    prof = [(0, z + radius)] + [(radius - math.cos(a) * radius, z + radius - math.sin(a) * radius) for a in [i / 14 * math.pi / 2 for i in range(1, 15)]] + [(height, z)]
    xs = [-half + i * (2 * half / 12) for i in range(13)]
    v = [(x, y, zz) for y, zz in prof for x in xs]
    n = len(xs)
    f = [(r * n + i, r * n + i + 1, (r + 1) * n + i + 1, (r + 1) * n + i) for r in range(len(prof) - 1) for i in range(n - 1)]
    return from_faces('wall', v, f)


def wall(z=-4.2, half=13, height=13):
    return from_faces('wall', [(-half, 0, z), (half, 0, z), (half, height, z), (-half, height, z)], [(0, 1, 2, 3)])


def arch_cut(z, openings, half=13, height=13, depth=1.1):
    """Wall with round-topped niches: (centre x, half width, height)."""
    seg = 28
    verts, faces = [], []
    def quad(*pts):
        i = len(verts); verts.extend(pts); faces.append((i, i + 1, i + 2, i + 3))
    edges = [-half]
    for cx, w, h in sorted(openings):
        quad((edges[-1], 0, z), (cx - w, 0, z), (cx - w, height, z), (edges[-1], height, z))
        pts = [(cx - w, 0)] + [(cx - math.cos(i / seg * math.pi) * w, h - w + math.sin(i / seg * math.pi) * w) for i in range(seg + 1)] + [(cx + w, 0)]
        for (xa, ya), (xb, yb) in zip(pts, pts[1:]):
            if xb - xa > 1e-6:
                quad((xa, ya, z), (xb, yb, z), (xb, height, z), (xa, height, z))
                quad((xa, 0, z - depth), (xb, 0, z - depth), (xb, yb, z - depth), (xa, ya, z - depth))
            quad((xa, ya, z), (xa, ya, z - depth), (xb, yb, z - depth), (xb, yb, z))
        edges.append(cx + w)
    quad((edges[-1], 0, z), (half, 0, z), (half, height, z), (edges[-1], height, z))
    o = from_faces('wall', verts, faces)
    bm = bmesh.new(); bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    bm.to_mesh(o.data)
    return o


def cylinder(x, z, r, h, seg=64, y=0, bevel=.03):
    prof = [(r, y), (r, y + h - bevel), (r - bevel * .3, y + h - bevel * .3), (r - bevel, y + h), (0.001, y + h)]
    v = [(x + math.cos(i / seg * 2 * math.pi) * rr, yy, z + math.sin(i / seg * 2 * math.pi) * rr) for rr, yy in prof for i in range(seg)]
    f = [(k * seg + i, k * seg + (i + 1) % seg, (k + 1) * seg + (i + 1) % seg, (k + 1) * seg + i) for k in range(len(prof) - 1) for i in range(seg)]
    o = from_faces('cyl', v, [q[::-1] for q in f])
    smooth(o)
    return o


def smooth(o, angle=40):
    o.data.shade_smooth()
    o.data.set_sharp_from_angle(angle=math.radians(angle))


# ---------------------------------------------------------------- light

def sun(strength=3.1, angle=2.2, color=(1, .9, .77)):
    l = bpy.data.lights.new('sun', 'SUN')
    l.energy, l.angle, l.color = strength, math.radians(angle), color
    o = bpy.data.objects.new('sun', l)
    o.rotation_euler = KEY.to_track_quat('Z', 'Y').to_euler()
    bpy.context.collection.objects.link(o)


def softbox(size=5, distance=9, strength=1.0, color=(1, .97, .93)):
    l = bpy.data.lights.new('box', 'AREA')
    l.shape, l.size, l.color = 'DISK', size, color
    l.energy = strength * math.pi * distance ** 2 * 4 / 2.4
    o = bpy.data.objects.new('box', l)
    o.location = KEY * distance
    o.rotation_euler = KEY.to_track_quat('Z', 'Y').to_euler()
    bpy.context.collection.objects.link(o)


def sky(strength=.55, color=(.88, .94, 1)):
    w = bpy.data.worlds.new('w')
    S.world = w
    w.use_nodes = True
    n = w.node_tree
    # Brighter from the front left, so corners and folds read even in the shade.
    geo = n.nodes.new('ShaderNodeNewGeometry')
    dot = n.nodes.new('ShaderNodeVectorMath'); dot.operation = 'DOT_PRODUCT'
    dot.inputs[1].default_value = Vector((.55, -.35, .75)).normalized()
    ramp = n.nodes.new('ShaderNodeMapRange')
    ramp.inputs['From Min'].default_value, ramp.inputs['To Min'].default_value, ramp.inputs['To Max'].default_value = -.6, .25 * strength, 1.7 * strength
    neg = n.nodes.new('ShaderNodeVectorMath'); neg.operation = 'SCALE'; neg.inputs['Scale'].default_value = -1
    n.links.new(geo.outputs['Incoming'], neg.inputs[0])
    n.links.new(neg.outputs[0], dot.inputs[0])
    n.links.new(dot.outputs['Value'], ramp.inputs['Value'])
    bg = n.nodes['Background']
    bg.inputs[0].default_value = (*color, 1)
    n.links.new(ramp.outputs[0], bg.inputs[1])


SIDE = Vector((0, 0, 1)).cross(KEY).normalized()
UP = KEY.cross(SIDE)


def on_light(u, v, distance, target=(0, 0, 0)):
    """A point `distance` towards the sun from `target`, shifted across the beam. Things here cast into the room only."""
    return P(*target) + KEY * distance + SIDE * u + UP * v


def blocker(points, faces, distance, target=(0, 0, 0)):
    m = bpy.data.meshes.new('blocker')
    m.from_pydata([on_light(u, v, distance, target) for u, v in points], [], faces)
    return add('blocker', m, .4, light=False)


def bar(u0, u1, v0, v1, distance, target=(0, 0, 0)):
    blocker([(u0, v0), (u1, v0), (u1, v1), (u0, v1)], [(0, 1, 2, 3)], distance, target)


def window(columns, rows, w, h, distance=7, at=(0, 0), frame=.12, target=(0, 0, 0), arch=False):
    """Panes in a large dark wall."""
    W, H = columns * w, rows * h
    u, v = at
    big = 150
    x0, x1, y0, y1 = u - W / 2, u + W / 2, v - H / 2, v + H / 2
    bar(-big, x0, -big, big, distance, target); bar(x1, big, -big, big, distance, target)
    bar(x0, x1, -big, y0, distance, target); bar(x0, x1, y1, big, distance, target)
    for i in range(1, columns):
        bar(x0 + i * w - frame / 2, x0 + i * w + frame / 2, y0, y1, distance, target)
    for i in range(1, rows):
        bar(x0, x1, y0 + i * h - frame / 2, y0 + i * h + frame / 2, distance, target)


def leaf_faces(verts, faces, base, direction, normal, length, width):
    side = direction.cross(normal).normalized()
    ts = [0, .12, .3, .5, .7, .88, 1]
    start = len(verts)
    for t in ts:
        w = width * math.sin(math.pi * min(t ** .75, 1)) + .002
        c = base + direction * length * t + normal * length * (-.18 * t * t)
        verts += [c - side * w, c + side * w]
    faces += [(start + 2 * i, start + 2 * i + 1, start + 2 * i + 3, start + 2 * i + 2) for i in range(len(ts) - 1)]


def branch(start, heading, length, leaf, spread=.9, count=26, width=.2, droop=.25):
    verts, faces = [], []
    pos, d = start.copy(), heading.normalized()
    for i in range(count):
        d = (d + Vector((R.uniform(-.1, .1), R.uniform(-.1, .1), R.uniform(-.1, .1) - droop / count))).normalized()
        nxt = pos + d * length / count
        q = Vector((0, 0, 1)).cross(d).normalized() * .018 * (1.3 - i / count)
        s = len(verts)
        verts += [pos - q, pos + q, nxt + q, nxt - q]
        faces.append((s, s + 1, s + 2, s + 3))
        if i > 2:
            a = i * 2.4 + R.uniform(-.4, .4)
            across = d.orthogonal().normalized()
            out = (d * (1.25 - spread) + (Matrix.Rotation(a, 3, d) @ across) * spread).normalized()
            leaf_faces(verts, faces, pos, out, Matrix.Rotation(R.uniform(0, 6), 3, out) @ out.orthogonal().normalized(), leaf * R.uniform(.75, 1.15), leaf * width)
        pos = nxt
    m = bpy.data.meshes.new('leaves')
    m.from_pydata(verts, [], faces)
    add('leaves', m, .25, light=False)


def foliage(distance, n, leaf, target=(0, 0, 0), width=.2, reach=4.2, hole=1.4):
    """Twigs reaching into the beam from its edges, thinner around the product."""
    for i in range(n):
        a = i / n * 2 * math.pi + R.uniform(-.3, .3)
        r = reach * R.uniform(.95, 1.25)
        start = on_light(math.cos(a) * r, math.sin(a) * r, distance + R.uniform(-1.2, 1.2), target)
        aim = on_light(math.cos(a + 1) * hole, math.sin(a + 1) * hole, distance, target)
        branch(start, aim - start, reach * R.uniform(.7, 1.05), leaf, width=width)


# ---------------------------------------------------------------- rooms

def room_studio():
    cove(-4.6, 2.2)
    softbox(5.5, 9, .62)
    sky(.5, (.96, .98, 1))


def room_window():
    cove(-4.0, .25)
    window(3, 5, 1.75, 1.5, 6, (0, 1.6), .13)
    sun(3.3, 1.7)
    sky(.48)


def room_leaves():
    cove(-4.0, .9)
    foliage(4.5, 12, .8, (-.4, 1.4, -2.2), reach=5.1, hole=2.4)
    foliage(9, 8, 1.0, (-.4, 1.4, -2.2), reach=5.9, hole=2.7)
    sun(2.9, 1.9)
    sky(.48)


def room_arches():
    arch_cut(-3.4, [(-3.1, 1.05, 3.6), (.15, 1.35, 4.3), (3.4, 1.05, 3.6)])
    foliage(6, 5, .9, (-1, 2, -3), reach=5, hole=3)
    sun(2.7, 2.2)
    sky(.48)


def room_steps():
    wall(-4.6)
    for i in range(5):
        box(-13, -1.65 - i * .75, i * .42 - .05, (i + 1) * .42, -4.7, -1.2, .025)
    cylinder(2.7, -3.0, .62, 7, bevel=.01)
    window(1, 1, 5.6, 7.6, 6, (.6, 1.6))
    sun(3.1, 2.2)
    sky(.47)


def room_curtain():
    half, height, cols, rows = 11, 9, 400, 12
    a, b = 1.3, 4.1
    v, f = [], []
    for j in range(rows + 1):
        y = (j / rows) ** 1.6 * height
        t = y / height
        for i in range(cols + 1):
            x = -half + 2 * half * i / cols
            u = x * 4.4 + math.sin(x * 1.1 + a) * 1.7 + math.sin(x * .47 + b) * 1.6 + t * .5 * math.sin(x * .9)
            fold = (math.sin(u) * .5 + .5) ** .8 * .3 + math.sin(u * 2.3 + a) * .03 * (1 - t) + math.sin(x * 2.1 + t * 3) * .04
            # The hem spreads a little where it touches the floor.
            v.append((x + math.cos(u) * .05, y + .012, -3.5 + fold * (1.12 - t * .3) + .1 * math.exp(-y * 5)))
    n = cols + 1
    f = [(r * n + i, r * n + i + 1, (r + 1) * n + i + 1, (r + 1) * n + i) for r in range(rows) for i in range(cols)]
    o = from_faces('curtain', v, f)
    o.data.shade_smooth()
    window(2, 4, 2.4, 1.9, 7, (.8, 1.7), .16)
    sun(2.7, 2.6)
    sky(.48)


def room_slats():
    wall(-4.0)
    x = -11.0
    while x < 11:
        box(x, x + .17, -.05, 11, -4.05, -3.82, .02, 1)
        x += .31
    window(1, 17, 5.6, .46, 6, (.7, 1.6), .17)
    sun(3.1, 1.0)
    sky(.48)


def room_plinths():
    cove(-4.4, .25)
    box(-3.6, -1.75, 0, 2.5, -3.6, -2.0, .03)
    box(-2.6, -1.65, 0, 1.15, -1.9, -.95, .03)
    box(1.75, 3.2, 0, 1.7, -3.3, -2.0, .03)
    cylinder(4.1, -2.6, .7, 3.1)
    window(1, 1, 6.4, 7.0, 7, (.5, 1.7))
    sun(3.0, 2.4)
    sky(.47)


FRONT = None  # where a tabletop ends; its front face hangs down from there


def room_table():
    global FRONT
    FRONT = 1.15
    wall(-1.75, height=11)
    r = .075
    prof = [(math.sin(a) * r, -r + math.cos(a) * r) for a in [i / 8 * math.pi / 2 for i in range(9)]]
    prof += [(r, y) for y in (-.3, -1, -3, -7)]
    xs = [-13 + i * 26 / 12 for i in range(13)]
    v = [(x, y, FRONT + z) for z, y in prof for x in xs]
    n = len(xs)
    o = from_faces('front', v, [((j + 1) * n + i, (j + 1) * n + i + 1, j * n + i + 1, j * n + i) for j in range(len(prof) - 1) for i in range(n - 1)])
    smooth(o, 50)
    softbox(3.2, 9, .8)
    sky(.42, (.97, .98, 1))


# ---------------------------------------------------------------- bake

def unwrap(o, margin):
    bpy.ops.object.select_all(action='DESELECT')
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=margin, area_weight=0, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode='OBJECT')


def bake(o, px, path):
    img = bpy.data.images.new(path, px, px, float_buffer=True)
    img.colorspace_settings.name = 'Non-Color'
    for m in o.data.materials:
        n = m.node_tree.nodes.new('ShaderNodeTexImage')
        n.image = img
        m.node_tree.nodes.active = n
    bpy.ops.object.select_all(action='DESELECT')
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.bake(type='DIFFUSE', pass_filter={'DIRECT', 'INDIRECT'}, margin=12, use_clear=True)
    a = np.empty(px * px * 4, np.float32)
    img.pixels.foreach_get(a)
    return a.reshape(px, px, 4)[::-1, :, :3]


def denoise(a, sigma=.05):
    """Edge-keeping blur: soft light has no detail smaller than this, the noise does."""
    out = np.zeros_like(a)
    total = np.zeros(a.shape[:2], np.float32)
    l = np.log(a.mean(2) + .02)
    # Compare smoothed brightness, so single noisy pixels don't count as edges.
    k = 2
    p = np.pad(l, k, mode='edge')
    guide = sum(p[k + dy:k + dy + l.shape[0], k + dx:k + dx + l.shape[1]] for dy in range(-k, k + 1) for dx in range(-k, k + 1)) / (2 * k + 1) ** 2
    for dy in range(-4, 5):
        for dx in range(-4, 5):
            w = np.exp(-(np.roll(guide, (dy, dx), (0, 1)) - guide) ** 2 / (2 * sigma ** 2) - (dx * dx + dy * dy) / 12)
            out += np.roll(a, (dy, dx), (0, 1)) * w[..., None]
            total += w
    return out / total[..., None]


def save(a, path, gain):
    a = np.clip(denoise(a) * gain / 2, 0, 1)
    a = np.where(a <= .0031308, a * 12.92, 1.055 * a ** (1 / 2.4) - .055)
    a = a * 255 + np.random.default_rng(1).uniform(-.5, .5, a.shape)
    Image.fromarray(a.round().clip(0, 255).astype(np.uint8)).save(path, quality=96, method=6)


globals()['room_' + ROOM]()
architecture = [o for o in bpy.data.objects if o.type == 'MESH' and o.name.split('.')[0] not in ('blocker', 'leaves')]
bpy.ops.object.select_all(action='DESELECT')
for o in architecture:
    o.select_set(True)
bpy.context.view_layer.objects.active = architecture[0]
if len(architecture) > 1:
    bpy.ops.object.join()
walls = architecture[0]
walls.name = 'walls'
unwrap(walls, .004)

x0, x1, z0, z1 = FLOOR
floor = from_faces('floor', [(x0, 0, z1), (x1, 0, z1), (x1, 0, z0), (x0, 0, z0)], [(0, 1, 2, 3)])
uv = floor.data.uv_layers.new(name='UVMap')
for loop, c in zip(floor.data.loops, [(0, 0), (1, 0), (1, 1), (0, 1)]):
    uv.data[loop.index].uv = c
# The floor goes on in front, outside the picture.
from_faces('apron', [(-40, -.001, 40), (40, -.001, 40), (40, -.001, 8), (-40, -.001, 8)], [(0, 1, 2, 3)])

f = bake(floor, FLOOR_PX, 'floor')
if FRONT is not None:
    # Past its edge there is only the ground, far below; the front face must not sit in the dark.
    for o in [o for o in bpy.data.objects if o.name in ('floor', 'apron')]:
        bpy.data.objects.remove(o)
    from_faces('top', [(-13, 0, FRONT), (13, 0, FRONT), (13, 0, -1.75), (-13, 0, -1.75)], [(0, 1, 2, 3)])
    from_faces('ground', [(-40, -7, 40), (40, -7, 40), (40, -7, -4), (-40, -7, -4)], [(0, 1, 2, 3)])
w = bake(walls, WALL_PX, 'walls')
if FOOT is not None:
    # Under the wall it is dark; keep that from bleeding into the last visible row.
    row = int(np.ceil((FOOT - z0) / (z1 - z0) * FLOOR_PX)) + 6
    f[:row] = f[row]
# Even out the exposure: bright spots near the product come out just above 1.
zz, xx = np.mgrid[z0:z1:FLOOR_PX * 1j, x0:x1:FLOOR_PX * 1j]
near = f[(np.abs(xx) < 2.5) & (np.abs(zz) < 2.2)].mean(1)
gain = 1.08 / np.percentile(near, 88)
print(ROOM, 'gain', round(float(gain), 2), 'shade', round(float(np.percentile(near, 8) * gain), 2), 'mean', (f[(np.abs(xx) < 2.5) & (np.abs(zz) < 2.2)].mean(0) * gain).round(2))
save(f, f'{OUT}/{ROOM}-floor.webp', gain)
save(w, f'{OUT}/{ROOM}-walls.webp', gain)

bpy.ops.object.select_all(action='DESELECT')
walls.select_set(True)
walls.data.materials.clear()
bpy.ops.export_scene.gltf(filepath=f'{OUT}/{ROOM}.glb', use_selection=True, export_materials='NONE', export_yup=True)
