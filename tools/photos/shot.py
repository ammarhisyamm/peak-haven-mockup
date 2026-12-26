"""Renders the studio photos of the vials with Cycles: python3 shot.py OUT_DIR SHOT [SIZE] [SAMPLES] [look]

A photo is not stored in color but as six grey pictures, so the app can put any label, wall, table, cap and liquid in it
(see src/lib/photo.ts). Light adds up: every surface is rendered with its own share of the light, using the red, green
and blue of one render as three separate surfaces. `look` renders one ordinary color picture instead, for judging the light.

Units: the radius of the vial (12 mm) is 1. The vial stands on z = 0 and faces -Y.
"""
import math, os, sys, time
import bpy
import numpy as np
from mathutils import Vector

OUT, SHOT = sys.argv[1], sys.argv[2]
SIZE = int(sys.argv[3]) if len(sys.argv) > 3 else 1800
SAMPLES = int(sys.argv[4]) if len(sys.argv) > 4 else 110
LOOK = 'look' in sys.argv
MM = 1 / 12
ABSORB = .5  # how strongly the liquid is colored in the render that measures its depth
ALBEDO = .8  # of a surface in the render that measures its light

SHOTS = {
    # aspect, camera distance, camera height, look-at (x, z), height in view, cap
    'solo': dict(aspect=1, dist=24, cam_z=2.7, at=(0, 2.33), view=6.3, cap='metal', vials=[0], back=4.6),
    'duo': dict(aspect=1.5, dist=24, cam_z=2.7, at=(0, 2.42), view=6.6, cap='metal', vials=[-1.32, 1.32], back=6.5),
    'trio': dict(aspect=1.5, dist=24, cam_z=2.7, at=(0, 2.35), view=6.3, cap='metal', vials=[-2.45, 0, 2.45], back=6.5),
    'carton': dict(aspect=1, dist=26, cam_z=3.4, at=(0, 3.15), view=8.3, cap='metal', vials=[1.52], box=-1.5, back=None),
    'ledge': dict(aspect=1.5, dist=19, cam_z=5.4, at=(-1.75, 1.75), view=7.3, cap='flip', vials=[0], back=5.2, ledge=1.9),
}
shot = SHOTS[SHOT]
BOX = (32 * MM, 80 * MM, 32 * MM)

bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene
S.render.engine = 'CYCLES'
C = S.cycles
C.samples = SAMPLES
C.use_adaptive_sampling = True
C.adaptive_threshold = .012
C.max_bounces, C.transmission_bounces, C.glossy_bounces, C.diffuse_bounces = 22, 20, 8, 4
C.caustics_reflective = C.caustics_refractive = True
C.blur_glossy = .6
C.sample_clamp_indirect = 6
C.use_denoising = True
C.denoiser = 'OPENIMAGEDENOISE'
S.render.use_persistent_data = True
S.render.resolution_x, S.render.resolution_y = (SIZE, round(SIZE / shot['aspect']))
S.view_settings.view_transform = 'Raw'
S.render.image_settings.file_format = 'OPEN_EXR'
S.render.image_settings.color_mode = 'RGB'
S.render.image_settings.color_depth = '32'

# ---------------------------------------------------------------- materials


def material(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    return m, m.node_tree.nodes, m.node_tree.links


def principled(name, rough, spec=.5, metallic=0, color=(.8, .8, .8)):
    m, n, _ = material(name)
    b = n['Principled BSDF']
    b.inputs['Roughness'].default_value = rough
    b.inputs['Specular IOR Level'].default_value = spec
    b.inputs['Metallic'].default_value = metallic
    b.inputs['Base Color'].default_value = (*color, 1)
    return m


def bump(m, scale, strength, detail=4, stretch=(1, 1, 1), distance=.02):
    n, l = m.node_tree.nodes, m.node_tree.links
    co, mp, nz, bp = (n.new('ShaderNode' + t) for t in ('TexCoord', 'Mapping', 'TexNoise', 'Bump'))
    mp.inputs['Scale'].default_value = stretch
    nz.inputs['Scale'].default_value = scale
    nz.inputs['Detail'].default_value = detail
    bp.inputs['Strength'].default_value = strength
    bp.inputs['Distance'].default_value = distance
    l.new(co.outputs['Object'], mp.inputs['Vector'])
    l.new(mp.outputs[0], nz.inputs['Vector'])
    l.new(nz.outputs[0], bp.inputs['Height'])
    for node in n:
        if 'Normal' in node.inputs and node.type.startswith('BSDF'):
            l.new(bp.outputs[0], node.inputs['Normal'])
    return m


def mottled(m, scale, low, detail=6):
    """Cloudy variation of the base color, `low` to 1. Returns the node that holds the color."""
    n, l = m.node_tree.nodes, m.node_tree.links
    co, nz, ramp, mul = n.new('ShaderNodeTexCoord'), n.new('ShaderNodeTexNoise'), n.new('ShaderNodeMapRange'), n.new('ShaderNodeVectorMath')
    nz.inputs['Scale'].default_value = scale
    nz.inputs['Detail'].default_value = detail
    ramp.inputs['From Min'].default_value, ramp.inputs['From Max'].default_value = .3, .7
    ramp.inputs['To Min'].default_value = low
    mul.operation = 'MULTIPLY'
    l.new(co.outputs['Object'], nz.inputs['Vector'])
    l.new(nz.outputs[0], ramp.inputs['Value'])
    l.new(ramp.outputs[0], mul.inputs[1])
    l.new(mul.outputs[0], n['Principled BSDF'].inputs['Base Color'])
    return mul


GLASS = 1.5
WATER = 1.33
liquid_nodes = []


def glass(name, ior, inside=None):
    """`inside`: which side of the surface is in the liquid ('front' or 'back'). Light that comes from there is colored by
    the way it went through the liquid."""
    m, n, l = material(name)
    n.remove(n['Principled BSDF'])
    g = n.new('ShaderNodeBsdfGlass')
    g.inputs['IOR'].default_value = ior
    g.inputs['Roughness'].default_value = 0
    l.new(g.outputs[0], n['Material Output'].inputs['Surface'])
    if inside:
        lp, geo, power = n.new('ShaderNodeLightPath'), n.new('ShaderNodeNewGeometry'), n.new('ShaderNodeVectorMath')
        side, length = n.new('ShaderNodeMath'), n.new('ShaderNodeMath')
        side.operation, length.operation = 'SUBTRACT', 'MULTIPLY'
        side.inputs[0].default_value = 1
        l.new(geo.outputs['Backfacing'], side.inputs[1])
        l.new(lp.outputs['Ray Length'], length.inputs[0])
        l.new(side.outputs[0] if inside == 'front' else geo.outputs['Backfacing'], length.inputs[1])
        channels = n.new('ShaderNodeCombineColor')
        rates = []
        for ch in ('Red', 'Green', 'Blue'):
            k, e = n.new('ShaderNodeMath'), n.new('ShaderNodeMath')
            k.operation, e.operation = 'MULTIPLY', 'EXPONENT'
            l.new(length.outputs[0], k.inputs[0])
            l.new(k.outputs[0], e.inputs[0])
            l.new(e.outputs[0], channels.inputs[ch])
            rates.append(k.inputs[1])
        l.new(channels.outputs[0], g.inputs['Color'])
        n.remove(power)
        liquid_nodes.append(rates)
    return m


def set_liquid(rgb):
    for rates in liquid_nodes:
        for socket, k in zip(rates, rgb):
            socket.default_value = -k


outer = bump(glass('glass', GLASS), 1.1, .05, 1)
wet = glass('wet', GLASS / WATER, 'front')
surface = glass('surface', WATER, 'back')
label = bump(principled('label', .46, .3), 60, .03)
paper = principled('paper', .8, .2, color=(.8, .8, .8))
rubber = principled('rubber', .45, .4, color=(.018, .018, .02))
alu = bump(principled('alu', .3, .5, 1, (.86, .87, .89)), 34, .05, 8)
metal_cap = bump(principled('metal_cap', .29, .5, 1), 26, .055, 9)
plastic_cap = bump(principled('plastic_cap', .36, .5), 40, .012)
board = bump(principled('board', .42, .4), 55, .035)
edge = principled('edge', .7, .2, color=(.8, .8, .8))
table = bump(principled('table', .2, .13), 7, .09, 9) if shot['back'] and SHOT != 'ledge' else bump(principled('table', .42 if SHOT == 'ledge' else .33, .5), 5, .07, 10)
wall = principled('wall', .95, .1)
table_color = mottled(table, 1.1 if SHOT == 'ledge' else .7, .8 if SHOT == 'ledge' else .93)
wall_color = mottled(wall, .16, .93, 4)

# ---------------------------------------------------------------- shapes


def lathe(name, profile, mats, x=0, steps=320, arc=None):
    """`profile` is a list of (radius, height, material index), from the bottom outside going up."""
    v, f, mi = [], [], []
    closed = arc is None
    cols = steps if closed else steps + 1
    for i in range(cols):
        a = i / steps * (2 * math.pi if closed else arc) + (math.pi / 2 if closed else math.pi / 2 + (2 * math.pi - arc) / 2)
        v += [(r * math.cos(a), r * math.sin(a), z) for r, z, _ in profile]
    n = len(profile)
    for i in range(steps):
        j = (i + 1) % cols
        for k in range(n - 1):
            f.append((i * n + k, j * n + k, j * n + k + 1, i * n + k + 1))
            mi.append(profile[k][2])
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(v, [], f)
    for m in mats:
        mesh.materials.append(m)
    mesh.polygons.foreach_set('material_index', mi)
    mesh.polygons.foreach_set('use_smooth', [True] * len(f))
    o = bpy.data.objects.new(name, mesh)
    o.location.x = x
    bpy.context.collection.objects.link(o)
    return o


def corner(r, z, radius, a0, a1, m=0, steps=14):
    """Rounded corner: `r`, `z` is the middle of the arc; angles in degrees, 0 = outwards, 90 = up."""
    out = []
    for i in range(steps + 1):
        a = math.radians(a0 + (a1 - a0) * i / steps)
        out.append((r + math.cos(a) * radius, z + math.sin(a) * radius, m))
    return out


def dense(points, step=.12):
    out = [points[0]]
    for (r0, z0, _), (r1, z1, m) in zip(points, points[1:]):
        k = max(1, int(math.hypot(r1 - r0, z1 - z0) / step))
        m0 = out[-1][2]
        for i in range(1, k + 1):
            out.append((r0 + (r1 - r0) * i / k, z0 + (z1 - z0) * i / k, m if i == k else m0))
    return out


LABEL_Z = (6.1 * MM, 36.65 * MM)  # 30.55 mm, as on the 10 ml vial in the app
SHOULDER = 37.6 * MM
NECK_R, NECK_Z = .665, 43.6 * MM
RIM_Z = 52 * MM
WALL = .085
LEVEL = (30 if SHOT == 'ledge' else 40.4) * MM  # in the ledge photo it stays behind the label


def shoulder(r0, r1, z0, z1, steps=36):
    """An S from the body into the neck."""
    out = []
    for i in range(steps + 1):
        t = i / steps
        # Quarter round over most of the way, then a small hollow into the neck.
        if t < .72:
            a = t / .72 * math.radians(74)
            out.append((r0 - (1 - math.cos(a)) * (r0 - r1) * 1.12, z0 + math.sin(a) * (z1 - z0) * .72, 0))
        else:
            rr, zz, _ = out[int(.72 * steps)]
            s = (t - .72) / .28
            out.append((rr + (r1 - rr) * (1 - (1 - s) ** 2.2), zz + (z1 - zz) * s ** 1.25, 0))
    return out


def vial(x, turn=0):
    R = .16
    body = [(0, .075, 0), (.45, .06, 0), (.68, .028, 0), (.76, .004, 0)] + corner(1 - R, R, R, -90, 0)
    body += [(1, SHOULDER, 0)] + shoulder(1, NECK_R, SHOULDER, NECK_Z) + [(NECK_R, RIM_Z, 0), (NECK_R - .17, RIM_Z, 0)]
    inner_r, floor = 1 - WALL, .24
    neck_in = NECK_R - .165
    inside = [(neck_in, RIM_Z, 0), (neck_in, NECK_Z + .02, 0)]
    inside += [(r, z, 0) for r, z, _ in reversed(shoulder(inner_r, neck_in, SHOULDER - .04, NECK_Z - .06))]
    inside += [(inner_r, LEVEL, 1)] if LEVEL < SHOULDER else []
    # Below the liquid the inner wall is a border between glass and liquid.
    inside = dense(inside)
    inside = [(r, z, 1 if z <= LEVEL + 1e-6 else 0) for r, z, _ in inside]
    low = [(inner_r, floor + .26, 1)] + [(r, z, 1) for r, z, _ in reversed(corner(inner_r - .26, floor + .26, .26, -90, 0))]
    low += [(.45, floor + .025, 1), (.2, floor + .05, 1), (0, floor + .055, 1)]
    prof = dense(body) + inside[1:] + dense([(inner_r, SHOULDER - .1, 1)] + low)
    o = lathe('vial', prof, [outer, wet], x)
    o.rotation_euler.z = turn
    # The liquid's top, creeping up the glass a little at the edge.
    edge_r = next(r for (r, z, _), (_, z1, _) in zip(inside, inside[1:]) if z >= LEVEL >= z1)
    top = [(edge_r + .012, LEVEL + .045, 0), (edge_r - .012, LEVEL + .022, 0), (edge_r - .04, LEVEL + .008, 0), (edge_r - .09, LEVEL, 0), (0, LEVEL, 0)]
    lathe('surface', dense(top), [surface], x)
    arc = 2 * math.pi * .985
    lathe('label', [(1.004, LABEL_Z[0], 0), (1.004, LABEL_Z[1], 0)], [label], x, arc=arc)
    back = lathe('paper', [(1.0025, LABEL_Z[1], 0), (1.0025, LABEL_Z[0], 0)], [paper], x, arc=arc)
    # Stopper: a plug in the neck under a disc that the cap holds down.
    plug = 46.4 * MM
    lathe('stopper', dense([(0, plug + .05, 0), (.3, plug + .05, 0), (.33, plug, 0)] + corner(neck_in - .035, plug + .035, .035, -90, 0, steps=6) + [(neck_in - .002, RIM_Z, 0), (NECK_R, RIM_Z + .002, 0), (NECK_R, RIM_Z + .12, 0), (0, RIM_Z + .12, 0)]), [rubber], x)
    if shot['cap'] == 'metal':
        r, lo, hi, q = .863, 48.2 * MM, 57.6 * MM, .125
        lathe('cap', dense([(NECK_R + .012, lo + .2, 0), (NECK_R + .012, lo + .012, 0), (NECK_R + .03, lo, 0)] + corner(r - .09, lo + .09, .09, -90, 0) + corner(r - q, hi - q, q, 0, 90, steps=20) + [(.5, hi + .012, 0), (0, hi + .015, 0)], .1), [metal_cap], x)
    else:
        r, lo, hi = .83, 47.4 * MM, 53.0 * MM
        lathe('crimp', dense([(NECK_R + .01, lo + .15, 0), (NECK_R + .02, lo, 0)] + corner(r - .055, lo + .055, .055, -90, 0) + corner(r - .05, hi - .05, .05, 0, 90) + [(0, hi, 0)], .1), [alu], x)
        r, lo, hi, q = .905, 53.2 * MM, 58.6 * MM, .1
        lathe('cap', dense([(0, lo, 0)] + corner(r - .05, lo + .05, .05, -90, 0) + corner(r - .015 - q, hi - q, q, 0, 90, steps=20) + [(.62, hi, 0), (.58, hi - .012, 0), (0, hi - .012, 0)], .1), [plastic_cap], x)


def slab(name, verts, faces, mat, bevel=0, segments=5):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.materials.append(mat)
    o = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(o)
    if bevel:
        b = o.modifiers.new('bevel', 'BEVEL')
        b.width, b.segments = bevel, segments
        mesh.polygons.foreach_set('use_smooth', [True] * len(faces))
        w = o.modifiers.new('normals', 'WEIGHTED_NORMAL')
        w.keep_sharp = False
    return o


def cuboid(name, lo, hi, mat, bevel=0, segments=5):
    v = [(x, y, z) for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]
    return slab(name, v, [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)], mat, bevel, segments)


for i, x in enumerate(shot['vials']):
    vial(x, i * 2.1)
if 'box' in shot:
    w, h, d = BOX
    cuboid('box', (shot['box'] - w / 2, -d / 2 + .1, 0), (shot['box'] + w / 2, d / 2 + .1, h), board, .035, 4)

HALF = 40
if shot['back'] is None:
    # One sheet of paper that curves up behind the products.
    z0, rad = 3.2, 2.6
    prof = [(-30, 0)] + [(z0 + math.sin(a) * rad, rad - math.cos(a) * rad) for a in np.linspace(0, math.pi / 2, 40)] + [(z0 + rad, 40)]
    verts = [(x, y, z) for y, z in prof for x in (-HALF, HALF)]
    n = len(prof)
    slab('floor', verts[:4], [(0, 1, 3, 2)], table)
    o = slab('wall', verts[2:], [(2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2) for i in range(n - 2)], wall)
    o.data.polygons.foreach_set('use_smooth', [True] * (n - 2))
else:
    front = -shot['ledge'] if 'ledge' in shot else -30
    cuboid('table', (-HALF, front, -14), (HALF, shot['back'], 0), table, .07 if 'ledge' in shot else .03, 6)
    far = shot['back'] + (.02 if 'ledge' in shot else 9)
    slab('wall', [(-60, far, -30), (60, far, -30), (60, far, 50), (-60, far, 50)], [(0, 1, 2, 3)], wall)

# ---------------------------------------------------------------- light


def lamp(where, to, size, power, spread=180, camera=False):
    d = bpy.data.lights.new('lamp', 'AREA')
    d.shape = 'RECTANGLE'
    d.size, d.size_y = size
    d.energy = power
    d.spread = math.radians(spread)
    o = bpy.data.objects.new('lamp', d)
    o.location = where
    o.rotation_euler = (Vector(to) - Vector(where)).to_track_quat('-Z', 'Y').to_euler()
    o.visible_camera = camera
    bpy.context.collection.objects.link(o)
    return o


def flag(x, y0, y1, height=9):
    """Black card beside the product: it is what glass shows along its edges. Only seen through glass."""
    m = principled('flag', 1, 0, color=(0, 0, 0))
    o = slab('flag', [(x, y0, -1), (x, y1, -1), (x, y1, height), (x, y0, height)], [(0, 1, 2, 3)], m)
    o.visible_camera = o.visible_diffuse = o.visible_shadow = o.visible_glossy = False
    return o


world = bpy.data.worlds.new('w')
S.world = world
world.use_nodes = True


def sky(v):
    world.node_tree.nodes['Background'].inputs[0].default_value = (v, v, v, 1)


if SHOT in ('solo', 'duo', 'trio'):
    sky(.035)
    wide = max(abs(x) for x in shot['vials'])
    # Tall softboxes at both sides, a little in front; the gaps between them draw the dark lines in glass and metal.
    lamp((-7.5 - wide, -7, 4.5), (0, 0, 2.4), (2.6, 11), 900)
    lamp((8.5 + wide, -5.5, 4), (0, 0, 2.4), (1.7, 10), 430)
    lamp((-1, -4, 13), (0, 0, 0), (9, 6), 380)
    # The wall gets its own light, strongest around the product.
    for side in (-1, 1):
        flag(side * (wide + 3.1), -1.5, 5)
    y = shot['back'] + 9
    lamp((-9, y - 8, 11), (-3, y, 3.2), (6, 6), 1700)
    lamp((9, y - 8, 9), (4, y, 2.2), (6, 6), 950)
    # From behind, low over the table: lights the liquid and the rims.
    lamp((0, shot['back'] + 2.2, 7.8), (0, 0, 1), (9, 1.6), 380)
elif SHOT == 'carton':
    sky(.22)
    flag(4.9, -1.5, 3)
    lamp((-9, -8, 8), (0, 0, 3), (5, 9), 1900)
    lamp((9.5, -6, 5), (0, 0, 2.4), (2.4, 10), 520)
    lamp((0, -3, 15), (0, 1, 0), (12, 8), 900)
else:
    sky(.2)
    lamp((-9, -5, 11), (0, 0, 2), (2.6, 2.6), 2100)
    lamp((-3, -13, 7), (0, 0, 2.4), (7, 7), 480)
    lamp((8, -4, 5), (0, 0, 2.4), (1.6, 8), 160)

cam = bpy.data.cameras.new('cam')
co = bpy.data.objects.new('cam', cam)
bpy.context.collection.objects.link(co)
S.camera = co
ax, az = shot['at']
# Straight ahead with the lens shifted up or down, as a product photographer does: upright lines stay upright.
eye = Vector((ax, -shot['dist'], shot['cam_z']))
co.location = eye
co.rotation_euler = (math.pi / 2, 0, 0)
cam.sensor_fit = 'VERTICAL'
cam.sensor_height = 24
cam.lens = 24 * shot['dist'] / shot['view']
cam.shift_y = (az - shot['cam_z']) / shot['view']
cam.clip_end = 500
if shot['back'] is not None:
    cam.dof.use_dof = True
    cam.dof.focus_distance = shot['dist'] - 1
    cam.dof.aperture_fstop = cam.lens / 1000 / (2 * (.16 if 'ledge' not in shot else .07))


def render(name):
    S.render.filepath = os.path.join(OUT, f'{SHOT}-{name}.exr')
    t = time.time()
    bpy.ops.render.render(write_still=True)
    print(SHOT, name, round(time.time() - t), 's', flush=True)


def paint(table_c, wall_c, print_c, cap_c, liquid):
    table_color.inputs[0].default_value = table_c
    wall_color.inputs[0].default_value = wall_c
    for m, c in ((label, print_c), (board, print_c), (metal_cap, cap_c), (plastic_cap, cap_c)):
        m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (*c, 1)
    set_liquid(liquid)


a, o3 = ALBEDO, (0, 0, 0)
if LOOK:
    colors = {'solo': ((.02, .09, .42), (.36, .44, .8)), 'duo': ((.3, .015, .1), (.42, .5, .82)), 'trio': ((.02, .09, .42), (.36, .44, .8)), 'carton': ((.5, .51, .55), (.5, .51, .55)), 'ledge': ((.1, .32, .72), (.72, .75, .8))}[SHOT]
    paint(*colors, (.03, .08, .3), (.8, .81, .83) if shot['cap'] == 'metal' else (.8, .8, .8), (2.4, 1.3, .02) if SHOT == 'solo' else o3)
    render('look')
else:
    paint((a, 0, 0), (0, a, 0), (0, 0, a), o3, o3)
    render('a')  # table, wall, print
    # Nothing but shine; the cap; everything together through a colored liquid, which tells how deep it is.
    grey = (0, 0, a)
    paint(grey, grey, grey, (0, a, a), (0, 0, ABSORB))
    render('b')
