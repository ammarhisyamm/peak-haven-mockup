"""Renders the studio photos of vials and bottles with Cycles: python3 shot.py OUT_DIR SET ITEM [PX_PER_UNIT] [SAMPLES] [look]

A photo is put together in the app (see src/lib/photo.ts): SET is an empty room, `sweep`, `studio`, `gloss` or `ledge`, rendered once as
ITEM `plate`, very wide so there is always room to crop. Every other ITEM is one product, rendered alone in the middle of
the same room. The app places any number of them side by side: inside its outline a product replaces the room, and around
it the room gets the shadow and the glow that the product had there.

Nothing is stored in color but as grey pictures, so the app can put any label, wall, table, cap and liquid in it. Light
adds up: every surface is rendered with its own share of the light, using the red, green and blue of one render as three
separate surfaces. `look` renders one ordinary color picture instead, for judging the light.

Units: the radius of the 10 ml vial (12 mm) is 1. Products stand on z = 0 and face -Y.
"""
import math, os, sys, time
import bpy
import numpy as np
from mathutils import Vector

OUT, SET, ITEM = sys.argv[1:4]
PX = int(sys.argv[4]) if len(sys.argv) > 4 else 200
SAMPLES = int(sys.argv[5]) if len(sys.argv) > 5 else 96
LOOK = 'look' in sys.argv
LEDGE, MATTE, SWEEP = SET == 'ledge', SET == 'studio', SET == 'sweep'
MM = 1 / 12
# How strongly the liquid is colored in the render that measures its depth; the thin brown glass needs more.
ABSORB = 3 if ITEM == 'dropper' else .5
ALBEDO = .8  # of a surface in the render that measures its light

# Radius and height of each product.
ITEMS = {
    'metal': (1, 58.6 * MM), 'flip': (1, 59.8 * MM),
    'dropper': (1.2, 7.3), 'nasal': (1.15, 7.6), 'pills': (1.85, 6.8), 'carton': (32 * MM / 2, 80 * MM),
}
# Where the table ends; how far away and how high the camera is.
BACK, DIST, CAM_Z = {'sweep': (9, 30, 2.5), 'studio': (3.2, 30, 2.5), 'gloss': (6.5, 24, 2.7), 'ledge': (5.2, 19, 5.4)}[SET]
# The part of the room in the picture, where the products stand: left, bottom, right, top.
if ITEM == 'plate':
    FRAME = (-16, -6, 16, 16)
else:
    _r, _h = ITEMS[ITEM]
    # In the ledge room the sun throws a long shadow to the right.
    FRAME = (-_r - 1.6, -3, _r + _h * 1.1 + .8, _h + .9) if LEDGE else (-_r - 2.6, -2.8, _r + 2.6, _h + .9)
SIZE = [round((FRAME[2] - FRAME[0]) * PX), round((FRAME[3] - FRAME[1]) * PX)]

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
S.render.resolution_x, S.render.resolution_y = SIZE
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
plastic = bump(principled('plastic', .4, .45), 30, .015)
bulb = bump(principled('bulb', .5, .35, color=(.02, .02, .022)), 30, .02)
amber = bump(glass('amber', GLASS, 'back'), 1.1, .05, 1)
amber_wet = glass('amber_wet', GLASS / WATER, 'back')
clear_top = glass('clear_top', WATER)
if LEDGE:
    table = bump(principled('table', .42, .5), 5, .07, 10)
elif MATTE:
    table = bump(principled('table', .44, .4), 9, .1, 9)
elif SWEEP:
    table = bump(principled('table', .24, .3), 6, .03, 6)
else:
    table = bump(principled('table', .2, .13), 7, .09, 9)
wall = principled('wall', .95, .1)
table_color = mottled(table, 1.1 if LEDGE else .7, .8 if LEDGE else .985 if SWEEP else .95)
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
SHOULDER = 39.6 * MM
NECK_R, NECK_Z = .665, 45.6 * MM
RIM_Z = 53.6 * MM
WALL = .085
LEVEL = (30 if LEDGE else 39.4) * MM  # in the ledge room it stays behind the label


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
    plug = 48 * MM
    lathe('stopper', dense([(0, plug + .05, 0), (.3, plug + .05, 0), (.33, plug, 0)] + corner(neck_in - .035, plug + .035, .035, -90, 0, steps=6) + [(neck_in - .002, RIM_Z, 0), (NECK_R, RIM_Z + .002, 0), (NECK_R, RIM_Z + .12, 0), (0, RIM_Z + .12, 0)]), [rubber], x)
    if ITEM == 'metal':
        r, lo, hi, q = .88, 49.9 * MM, 58.6 * MM, .12
        lathe('cap', dense([(NECK_R + .012, lo + .2, 0), (NECK_R + .012, lo + .012, 0), (NECK_R + .03, lo, 0)] + corner(r - .09, lo + .09, .09, -90, 0) + corner(r - q, hi - q, q, 0, 90, steps=20) + [(.5, hi + .012, 0), (0, hi + .015, 0)], .1), [metal_cap], x)
    else:
        r, lo, hi = .83, 49 * MM, 54.4 * MM
        lathe('crimp', dense([(NECK_R + .01, lo + .15, 0), (NECK_R + .02, lo, 0)] + corner(r - .055, lo + .055, .055, -90, 0) + corner(r - .05, hi - .05, .05, 0, 90) + [(0, hi, 0)], .1), [alu], x)
        r, lo, hi, q = .905, 54.6 * MM, 59.8 * MM, .1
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


def ribbed(name, profile, mat, ribs, depth, z0, z1):
    """A lathe with grooves between the heights z0 and z1."""
    o = lathe(name, dense(profile, .06), [mat], steps=ribs * 8)
    for v in o.data.vertices:
        r = math.hypot(v.co.x, v.co.y)
        if z0 < v.co.z < z1 and r > .1:
            k = 1 - depth / r * (.5 + .5 * math.cos(math.atan2(v.co.y, v.co.x) * ribs)) ** 2
            v.co.x, v.co.y = v.co.x * k, v.co.y * k
    return o


def wrap(radius, bottom, top):
    """Label around a straight body."""
    arc = 2 * math.pi * .985
    lathe('label', [(radius * 1.004, bottom, 0), (radius * 1.004, top, 0)], [label], arc=arc)
    lathe('paper', [(radius * 1.0025, top, 0), (radius * 1.0025, bottom, 0)], [paper], arc=arc)


def dropper():
    """Brown glass with a rubber bulb on a metal collar."""
    R, neck, up, top = 1.2, .56, 3.85, 4.72
    body = [(0, .07, 0), (.6, .05, 0), (.9, .012, 0)] + corner(R - .2, .2, .2, -90, 0) + [(R, up, 0)]
    round_ = [(neck + .14 + (R - neck - .14) * math.cos(a), up + .62 * math.sin(a), 0) for a in np.linspace(.05, math.pi / 2 * .97, 24)]
    body += round_ + [(neck, up + .72, 0), (neck, top, 0), (neck - .12, top, 0)]
    level, r = 3.3, R - .1
    inner = [(neck - .12, up + .66, 0)] + [(q - .1, z - .08, 0) for q, z, _ in reversed(round_)] + [(r, level, 1)]
    inner = dense(inner)
    low = [(r, level, 1), (r, .5, 1)] + [(q, z, 1) for q, z, _ in reversed(corner(r - .24, .44, .24, -90, 0))] + [(.4, .22, 1), (0, .26, 1)]
    lathe('dropper', dense(body) + inner + dense(low)[1:], [amber, amber_wet])
    lathe('surface', dense([(r + .01, level + .04, 0), (r - .03, level + .01, 0), (r - .09, level, 0), (0, level, 0)]), [clear_top])
    wrap(R, .42, 3.62)
    # The collar hides the thread.
    c = .74
    ribbed('collar', [(neck + .03, 4.58, 0), (c - .03, 4.58, 0), (c, 4.62, 0), (c, 5.3, 0)] + corner(c - .07, 5.33, .07, 0, 90) + [(0, 5.4, 0)], metal_cap, 64, .022, 4.68, 5.28)
    b = .43
    lathe('bulb', dense([(0, 5.38, 0), (b + .07, 5.38, 0), (b + .07, 5.5, 0), (b, 5.56, 0), (b, 6.3, 0), (b - .03, 6.6, 0)] + corner(b - .33, 6.97, .33, 8, 90) + [(0, 7.3, 0)]), [bulb])


def nasal():
    """White spray bottle: a finger rest and a slim nozzle in the color of the cap."""
    R = 1.15
    prof = [(0, .05, 0), (.8, .03, 0)] + corner(R - .16, .16, .16, -90, 0) + [(R, 4.1, 0)]
    prof += [(.55 + (R - .55) * math.cos(a), 4.1 + .62 * math.sin(a), 0) for a in np.linspace(.05, math.pi / 2, 24)] + [(.5, 4.72, 0), (.5, 5, 0), (0, 5, 0)]
    lathe('body', dense(prof), [plastic])
    wrap(R, .42, 3.86)
    ribbed('collar', [(.5, 4.82, 0), (.7, 4.82, 0), (.73, 4.86, 0), (.73, 5.24, 0)] + corner(.67, 5.26, .06, 0, 90) + [(0, 5.33, 0)], plastic_cap, 48, .024, 4.88, 5.22)
    rest = [(0, 5.4, 0), (.86, 5.4, 0)] + corner(.88, 5.47, .07, -90, 90, steps=10) + [(.5, 5.6, 0), (.42, 5.72, 0), (.37, 5.95, 0), (.31, 7.0, 0)] + corner(.2, 7.44, .13, 10, 90) + [(.06, 7.58, 0), (.045, 7.52, 0), (0, 7.52, 0)]
    lathe('stem', [(.34, 5.3, 0), (.34, 5.42, 0)], [plastic_cap])
    lathe('nozzle', dense(rest), [plastic_cap])


def pills():
    """Wide white bottle with a ribbed screw cap."""
    R, c = 1.85, 1.5
    prof = [(0, .08, 0), (1.3, .05, 0)] + corner(R - .2, .2, .2, -90, 0) + [(R, 4.6, 0)]
    prof += [(1.32 + (R - 1.32) * math.cos(a), 4.6 + .62 * math.sin(a), 0) for a in np.linspace(.05, math.pi / 2, 24)] + [(1.3, 5.26, 0), (1.3, 5.6, 0), (0, 5.6, 0)]
    lathe('body', dense(prof), [plastic])
    wrap(R, .45, 4.38)
    ribbed('cap', [(1.3, 5.36, 0), (c - .02, 5.36, 0), (c, 5.4, 0), (c, 6.66, 0)] + corner(c - .13, 6.67, .13, 0, 90) + [(1.2, 6.8, 0), (1.15, 6.77, 0), (0, 6.77, 0)], plastic_cap, 90, .03, 5.5, 6.66)


if ITEM == 'dropper':
    dropper()
elif ITEM == 'nasal':
    nasal()
elif ITEM == 'pills':
    pills()
elif ITEM == 'carton':
    w = d = 2 * ITEMS[ITEM][0]
    h = ITEMS[ITEM][1]
    cuboid('box', (-w / 2, -d / 2 + .1, 0), (w / 2, d / 2 + .1, h), board, .035, 4)
elif ITEM != 'plate':
    vial(0)
products = [o for o in bpy.context.collection.objects]

HALF = 60
FRONT = -1.9 if LEDGE else -40
FAR = BACK + (.02 if LEDGE else 9)
if SWEEP:
    # One sheet of paper: the floor bends up into the wall. Its color goes over from the one to the other on the way back.
    bend = 9
    curve = [(FRONT, 0), (-10, 0), (0, 0), (BACK, 0)]
    curve += [(BACK + bend * math.sin(a), bend - bend * math.cos(a)) for a in np.linspace(0, math.pi / 2, 33)[1:]] + [(BACK + bend, 60)]
    n = len(curve)
    wall_object = slab('table', [(x, y, z) for x in (-90, 90) for y, z in curve], [(i, i + n, i + n + 1, i + 1) for i in range(n - 1)], table)
    wall_object.data.polygons.foreach_set('use_smooth', [True] * (n - 1))
    n, l = table.node_tree.nodes, table.node_tree.links
    where, axis, fade, mix = (n.new('ShaderNode' + t) for t in ('NewGeometry', 'SeparateXYZ', 'MapRange', 'Mix'))
    mix.data_type = 'RGBA'
    fade.interpolation_type = 'SMOOTHSTEP'
    fade.inputs['From Min'].default_value, fade.inputs['From Max'].default_value = -2, BACK + bend * .8
    l.new(where.outputs['Position'], axis.inputs[0])
    l.new(axis.outputs['Y'], fade.inputs['Value'])
    l.new(fade.outputs[0], mix.inputs['Factor'])
    colors = [i for i in mix.inputs if i.type == 'RGBA']
    sheet = [o for o in mix.outputs if o.type == 'RGBA'][0]
    l.new(sheet, table_color.inputs[0])
    table_slot, wall_slot = colors
else:
    table_slot, wall_slot = table_color.inputs[0], wall_color.inputs[0]
    cuboid('table', (-HALF, FRONT, -20), (HALF, BACK, 0), table, .07 if LEDGE else .03, 6)
    wall_object = slab('wall', [(-90, FAR, -40), (90, FAR, -40), (90, FAR, 60), (-90, FAR, 60)], [(0, 1, 2, 3)], wall)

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


# Softboxes beside the product shine on nothing else, so the empty room looks the same wherever a product stands.
near, far = bpy.data.collections.new('near'), bpy.data.collections.new('far')
for o in products:
    near.objects.link(o)
far.objects.link(wall_object)


def wash(*args):
    """Light for the wall alone, wide enough that the picture can be cropped anywhere. The table does not mirror it."""
    o = lamp(*args)
    o.light_linking.receiver_collection = far
    o.visible_glossy = False


def softbox(*args):
    lamp(*args).light_linking.receiver_collection = near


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


R = 0 if ITEM == 'plate' else ITEMS[ITEM][0] - 1
TALL = 1 if ITEM == 'plate' else max(1, ITEMS[ITEM][1] / 4.9)
if SWEEP:
    sky(.24)
    if ITEM != 'plate':
        softbox((-7.5 - R, -8, 4.5), (0, 0, 2.4 * TALL), (3, 11 * TALL), 620 * TALL)
        softbox((8.5 + R, -6, 4), (0, 0, 2.4 * TALL), (1.8, 10 * TALL), 300 * TALL)
        for side in (-1, 1):
            flag(side * (R + 3.2), -1.5, 4)
    # From the left and a little behind: the shadow falls to the right.
    lamp((-62, 16, 46), (0, 0, 0), (18, 18), 31000).visible_glossy = False
    lamp((0, -6, 22), (0, 4, 0), (90, 16), 6900).visible_glossy = False
    lamp((-4, 2, 20), (-4, 20, 7), (30, 14), 1900).visible_glossy = False
elif MATTE:
    sky(.22)
    if ITEM != 'plate':
        softbox((-7.5 - R, -8, 4.5), (0, 0, 2.4 * TALL), (3, 11 * TALL), 560 * TALL)
        softbox((8.5 + R, -6, 4), (0, 0, 2.4 * TALL), (1.8, 10 * TALL), 270 * TALL)
        for side in (-1, 1):
            flag(side * (R + 4.1), -1.5, 3)
    # One big soft light overhead: a small soft shadow around the foot.
    lamp((0, -5, 15), (0, 0, 0), (60, 12), 5000).visible_glossy = False
    # From behind, low over the table: a faint glow in front of the glass.
    lamp((0, BACK + 1.4, 8.5), (0, 0, 0), (60, 1.6), 1500)
    wash((-4, FAR - 16, 9), (-4, FAR, 5), (14, 10), 750)
    wash((0, FAR - 22, 14), (0, FAR, 6), (90, 24), 7000)
elif not LEDGE:
    sky(.035)
    if ITEM != 'plate':
        # Tall softboxes at both sides, a little in front; the gaps between them draw the dark lines in glass and metal.
        softbox((-7.5 - R, -7, 4.5), (0, 0, 2.4 * TALL), (2.6, 11 * TALL), 900 * TALL)
        softbox((8.5 + R, -5.5, 4), (0, 0, 2.4 * TALL), (1.7, 10 * TALL), 430 * TALL)
        for side in (-1, 1):
            flag(side * (R + 4.1), -1.5, 5)
    lamp((0, -4, 14), (0, 0, 0), (60, 6), 1500).visible_glossy = False
    # The wall gets its own light, strongest left of the middle.
    wash((-5, FAR - 13, 8), (-5, FAR, 5), (12, 9), 1700)
    wash((0, FAR - 20, 14), (0, FAR, 6), (90, 24), 9500)
    # From behind, low over the table: lights the liquid and the rims.
    lamp((0, BACK + 2.2, 7.8), (0, 0, 1), (60, 1.6), 2100)
else:
    sky(.2)
    # The sun, far enough away to shine the same on the whole table.
    lamp((-45, -25, 55), (0, 0, 2), (13, 13), 2100 * 25)
    lamp((-3, -13, 7), (0, 0, 2.4), (50, 7), 2600)
    if ITEM != 'plate':
        softbox((8 + R, -4, 5), (0, 0, 2.4 * TALL), (1.6, 8 * TALL), 160 * TALL)

cam = bpy.data.cameras.new('cam')
co = bpy.data.objects.new('cam', cam)
bpy.context.collection.objects.link(co)
S.camera = co
# Straight ahead with the lens shifted, as a product photographer does: upright lines stay upright.
left, low, right, high = FRAME
view = high - low
co.location = (0, -DIST, CAM_Z)
co.rotation_euler = (math.pi / 2, 0, 0)
cam.sensor_fit = 'VERTICAL'
cam.sensor_height = 24
cam.lens = 24 * DIST / view
# Both shifts count in heights of the picture.
cam.shift_x = (left + right) / 2 / view
cam.shift_y = ((low + high) / 2 - CAM_Z) / view
cam.clip_end = 500
cam.dof.use_dof = True
cam.dof.focus_distance = DIST - 1
cam.dof.aperture_fstop = cam.lens / 1000 / (2 * (.07 if LEDGE else .16))


def render(name):
    S.render.filepath = os.path.join(OUT, f'{SET}-{ITEM}-{name}.exr')
    t = time.time()
    bpy.ops.render.render(write_still=True)
    print(SET, ITEM, name, round(time.time() - t), 's', flush=True)


def paint(table_c, wall_c, print_c, cap_c, liquid):
    for slot, c in ((table_slot, table_c), (wall_slot, wall_c)):
        slot.default_value = (*c, 1)[:len(slot.default_value)]
    for m, c in ((label, print_c), (board, print_c), (metal_cap, cap_c), (plastic_cap, cap_c)):
        m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (*c, 1)
    set_liquid(liquid)


a, o3 = ALBEDO, (0, 0, 0)
if LOOK:
    paint(*{'sweep': ((.78, .78, .79), (.78, .78, .79)), 'studio': ((.62, .25, .36), (.5, .53, .66)), 'gloss': ((.02, .09, .42), (.36, .44, .8)), 'ledge': ((.1, .32, .72), (.72, .75, .8))}[SET], (.7, .7, .7), (.8, .81, .83), (.25, 1.1, 3.2) if ITEM == 'dropper' else (3, 2.2, .1) if ITEM == 'flip' else o3)
    render('look')
else:
    paint((a, 0, 0), (0, a, 0), (0, 0, a), o3, o3)
    render('a')  # table, wall, print
    # Nothing but shine; the cap; everything together through a colored liquid, which tells how deep it is.
    grey = (0, 0, a)
    paint(grey, grey, grey, (0, a, a), (0, 0, ABSORB))
    render('b')
    if ITEM != 'plate':
        # The outline: the product glows, the room is black.
        white = bpy.data.materials.new('white')
        white.use_nodes = True
        nodes = white.node_tree.nodes
        light = nodes.new('ShaderNodeEmission')
        white.node_tree.links.new(light.outputs[0], nodes['Material Output'].inputs['Surface'])
        for o in list(bpy.context.collection.objects):
            if o.type == 'LIGHT' or (o.type == 'MESH' and o not in products):
                o.hide_render = True
        for o in products:
            for i in range(len(o.data.materials)):
                o.data.materials[i] = white
        sky(0)
        C.samples, C.use_denoising = 32, False
        render('m')
