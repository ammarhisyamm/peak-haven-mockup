"""Renders the surface materials of the 3D scenes with Cycles: python3 materials.py OUT_DIR [name ...]

Each is a flat 2 x 2 sample seen from straight above, lit from the same side as the key light in the app, so
pores and grain carry their own small shadows. The edges are blended to make the picture repeat.
"""
import sys, math, random
import bpy
import numpy as np
from PIL import Image

SIZE, EDGE, SAMPLES = 1024, 160, 40
OUT = sys.argv[1]


class Nodes:
    """Small helper to write shader graphs as expressions."""

    def __init__(self, mat):
        self.t = mat.node_tree
        self.bsdf = self.t.nodes['Principled BSDF']
        self.pos = self.t.nodes.new('ShaderNodeNewGeometry').outputs['Position']

    def link(self, value, socket):
        if hasattr(value, 'is_output'):
            self.t.links.new(value, socket)
        else:
            socket.default_value = value

    def node(self, kind, out=0, props=None, **inputs):
        n = self.t.nodes.new('ShaderNode' + kind)
        for k, v in (props or {}).items():
            setattr(n, k, v)
        for k, v in inputs.items():
            self.link(v, n.inputs[int(k[1:]) if k[0] == 'i' and k[1:].isdigit() else k.replace('_', ' ')])
        return n.outputs[out]

    def scale(self, x, y=None, z=1, move=(0, 0, 0)):
        return self.node('Mapping', Vector=self.pos, Scale=(x, y or x, z), Location=move)

    def warped(self, scale, amount, move=(0, 0, 0)):
        """Position pushed around by a coarser noise, for natural bends without the streaks of `Distortion`."""
        push = self.node('TexNoise', 1, Vector=self.scale(scale * .9, move=(move[1] + 5, 2, 0)), Detail=4.0)
        push = self.node('VectorMath', props={'operation': 'SCALE'}, i0=push, Scale=amount)
        return self.node('VectorMath', props={'operation': 'ADD'}, i0=self.scale(scale, move=move), i1=push)

    def noise(self, vec, scale=1, detail=6, rough=.55, warp=0):
        return self.node('TexNoise', Vector=vec, Scale=scale, Detail=detail, Roughness=rough, Distortion=warp)

    def math(self, op, a, b=0.0, c=0.0):
        return self.node('Math', props={'operation': op}, i0=a, i1=b, i2=c)

    def ramp(self, fac, stops):
        n = self.t.nodes.new('ShaderNodeValToRGB')
        self.link(fac, n.inputs[0])
        e = n.color_ramp.elements
        while len(e) < len(stops):
            e.new(.5)
        for el, (p, c) in zip(e, stops):
            el.position = p
            el.color = (*((c, c, c) if isinstance(c, (int, float)) else srgb(c)), 1)
        return n.outputs[0]

    def mix(self, fac, a, b, mode='MIX'):
        n = self.t.nodes.new('ShaderNodeMix')
        n.data_type, n.blend_type = 'RGBA', mode
        self.link(fac, n.inputs[0])
        self.link(a if hasattr(a, 'is_output') else (*srgb(a), 1), n.inputs[6])
        self.link(b if hasattr(b, 'is_output') else (*srgb(b), 1), n.inputs[7])
        return n.outputs[2]

    def bump(self, height, strength, distance):
        prev = self.bsdf.inputs['Normal'].links
        n = self.t.nodes.new('ShaderNodeBump')
        n.inputs['Strength'].default_value = strength
        n.inputs['Distance'].default_value = distance
        self.link(height, n.inputs['Height'])
        if prev:
            self.t.links.new(prev[0].from_socket, n.inputs['Normal'])
        self.t.links.new(n.outputs[0], self.bsdf.inputs['Normal'])

    def finish(self, color, rough=.7):
        self.link(color if hasattr(color, 'is_output') else (*srgb(color), 1), self.bsdf.inputs['Base Color'])
        self.link(rough, self.bsdf.inputs['Roughness'])
        self.bsdf.inputs['Specular IOR Level'].default_value = .25


def srgb(h):
    return [(((int(h[i:i + 2], 16) / 255) + .055) / 1.055) ** 2.4 for i in (1, 3, 5)]


def plaster(n):
    """Hand-smoothed lime plaster: broad cloudy tones, shallow overlapping strokes, a little grain."""
    cloud = n.noise(n.warped(1.0, .35), 1, 7, .58)
    strokes = n.noise(n.warped(1.7, .5, (3, 1, 0)), 1, 5, .5)
    n.bump(strokes, .3, .06)
    n.bump(n.noise(n.scale(60), 1, 4, .7), .3, .01)
    n.finish(n.mix(n.ramp(cloud, [(.3, 0), (.7, 1)]), '#cbc8c4', '#efeeec'))


def concrete(n):
    cloud = n.noise(n.scale(1.4), 1, 9, .62, .4)
    speck = n.noise(n.scale(55), 1, 3, .7)
    pores = n.node('TexVoronoi', Vector=n.node('VectorMath', props={'operation': 'ADD'}, i0=n.scale(9), i1=n.node('TexNoise', 1, Vector=n.scale(4))), Scale=1.0)
    gate = n.ramp(n.noise(n.scale(2.6, move=(7, 2, 0)), 1, 3), [(.5, 0), (.62, 1)])
    hole = n.math('MULTIPLY', n.ramp(pores, [(.05, 1), (.11, 0)]), gate)
    n.bump(n.math('SUBTRACT', 1, hole), .9, .03)
    n.bump(speck, .25, .01)
    base = n.mix(n.ramp(cloud, [(.3, 0), (.7, 1)]), '#b3b1ad', '#d2d0cc')
    base = n.mix(n.math('MULTIPLY', n.ramp(speck, [(.35, 1), (.5, 0)]), .25), base, '#8f8d8a')
    n.finish(n.mix(n.math('MULTIPLY', hole, .55), base, '#6d6a66'))


def travertine(n):
    warp = n.noise(n.scale(1.1), 1, 5, .55)
    band = n.noise(n.node('Mapping', Vector=n.node('VectorMath', props={'operation': 'ADD'}, i0=n.scale(.55, 5.5), i1=n.node('TexNoise', 1, Vector=n.scale(1.3)))), 1, 9, .6)
    pit = n.noise(n.scale(7, 24, move=(2, 9, 0)), 1, 5, .6)
    where = n.ramp(n.noise(n.scale(1.2, 5, move=(5, 5, 0)), 1, 4), [(.47, 0), (.6, 1)])
    hole = n.math('MULTIPLY', n.ramp(pit, [(.63, 0), (.7, 1)]), where)
    n.bump(n.math('SUBTRACT', 1, hole), .8, .03)
    n.bump(n.noise(n.scale(45), 1, 4, .7), .15, .01)
    c = n.ramp(band, [(.3, '#c9b193'), (.44, '#dccab0'), (.55, '#e8dbc6'), (.7, '#d6c0a2')])
    c = n.mix(n.math('MULTIPLY', n.ramp(warp, [(.4, 0), (.7, 1)]), .4), c, '#efe5d5')
    n.finish(n.mix(n.math('MULTIPLY', hole, .5), c, '#a68e70'))


def veins(n, scale, width, seed, warp=1.0):
    """Thin lines where a noise crosses its middle value."""
    v = n.noise(n.warped(scale, warp * .5, (seed, seed * 1.7, seed * .3)), 1, 9, .54)
    d = n.math('ABSOLUTE', n.math('SUBTRACT', v, .5))
    return n.math('SUBTRACT', 1, n.math('MINIMUM', n.math('DIVIDE', d, width), 1))


def marble(n):
    cloud = n.noise(n.warped(.9, .5), 1, 8, .6)
    gate = n.ramp(n.noise(n.scale(.8, move=(4, 1, 0)), 1, 3), [(.4, .1), (.62, 1)])
    a = n.math('MULTIPLY', n.math('POWER', veins(n, .55, .035, 2.0, 1.2), 1.6), gate)
    b = n.math('MULTIPLY', n.math('POWER', veins(n, 1.5, .018, 6.0, .8), 2), .45)
    halo = n.math('MULTIPLY', n.math('POWER', veins(n, .55, .16, 2.0, 1.2), 2), n.math('MULTIPLY', gate, .5))
    c = n.mix(n.ramp(cloud, [(.35, 0), (.75, 1)]), '#f3f2f0', '#dfdedd')
    c = n.mix(halo, c, '#c3c2c3')
    c = n.mix(n.math('MULTIPLY', a, .8), c, '#83817f')
    n.finish(n.mix(n.math('MULTIPLY', b, .7), c, '#a8a19a'), .25)


def slate(n):
    cloud = n.noise(n.warped(.8, .5), 1, 8, .62)
    a = n.math('MULTIPLY', n.math('POWER', veins(n, .5, .02, 3.0, 1.0), 2), n.ramp(n.noise(n.scale(.9, move=(1, 8, 0)), 1, 3), [(.45, 0), (.65, 1)]))
    layers = n.noise(n.warped(2.2, .3), 1, 10, .62)
    n.bump(layers, .3, .04)
    c = n.mix(n.ramp(cloud, [(.3, 0), (.7, 1)]), '#3a3d42', '#565a60')
    n.finish(n.mix(n.math('MULTIPLY', a, .6), c, '#b9b4aa'), .5)


def wood(n, light='#dcb98c', mid='#c79b69', dark='#a47746'):
    x, y = (n.node('SeparateXYZ', i, Vector=n.pos) for i in (0, 1))
    boards = 4
    v = n.math('MULTIPLY', n.math('ADD', y, 1), boards / 2)
    board = n.math('FLOOR', v)
    rnd = n.node('TexWhiteNoise', props={'noise_dimensions': '1D'}, W=board)
    edge = n.math('ABSOLUTE', n.math('SUBTRACT', n.math('FRACT', v), .5))
    along = n.math('ADD', x, n.math('MULTIPLY', rnd, 17))
    p = n.node('CombineXYZ', X=n.math('MULTIPLY', along, .55), Y=n.math('MULTIPLY', y, 5.5), Z=n.math('MULTIPLY', rnd, 9))
    swirl = n.noise(p, 1, 3, .5, .4)
    ring = n.math('FRACT', n.math('MULTIPLY', swirl, 9))
    ring = n.math('MULTIPLY', n.ramp(ring, [(0, 0), (.75, 1), (1, 0)]), 1)
    fibre = n.noise(n.node('CombineXYZ', X=n.math('MULTIPLY', along, 3), Y=n.math('MULTIPLY', y, 90), Z=rnd), 1, 4, .7)
    pore = n.ramp(n.noise(n.node('CombineXYZ', X=n.math('MULTIPLY', along, 7), Y=n.math('MULTIPLY', y, 130), Z=rnd), 1, 2, .5), [(.6, 0), (.68, 1)])
    seam = n.ramp(edge, [(.485, 0), (.496, 1)])
    c = n.mix(n.math('MULTIPLY', ring, .55), light, mid)
    c = n.mix(n.math('MULTIPLY', n.ramp(fibre, [(.35, 1), (.6, 0)]), .4), c, dark)
    c = n.mix(n.math('MULTIPLY', pore, .4), c, dark)
    c = n.mix(n.math('MULTIPLY', rnd, .35), c, mid)
    n.bump(n.math('SUBTRACT', 1, seam), 1, .03)
    n.bump(fibre, .22, .012)
    n.finish(n.mix(n.math('MULTIPLY', seam, .8), c, '#4a3018'), .5)


def walnut(n):
    wood(n, '#8c6243', '#6b452b', '#43291a')


def terrazzo(n):
    chips = '#c9a184 #8f9a8c #6d6a6c #d8bd93 #b9b4ad #e6ded2 #a8705a'.split()
    base = n.mix(n.noise(n.scale(20), 1, 4), '#ece7df', '#e2dcd2')
    warp = n.node('VectorMath', props={'operation': 'ADD'}, i0=n.pos, i1=n.node('VectorMath', props={'operation': 'SCALE'}, i0=n.node('TexNoise', 1, Vector=n.scale(9)), Scale=.025))
    for scale, size, keep in ((7, .3, .55), (15, .3, .5), (34, .3, .5)):
        inputs = {'Vector': warp, 'Scale': scale, 'Randomness': 1.0}
        dist = n.node('TexVoronoi', props={'voronoi_dimensions': '2D', 'feature': 'DISTANCE_TO_EDGE'}, **inputs)
        cell = n.node('TexVoronoi', 1, props={'voronoi_dimensions': '2D'}, **inputs)
        r, g = (n.node('SeparateColor', i, Color=cell) for i in (0, 1))
        shape = n.math('MULTIPLY', n.ramp(dist, [(.1, 0), (.115, 1)]), n.math('GREATER_THAN', g, keep))
        ramp = n.t.nodes.new('ShaderNodeValToRGB')
        ramp.color_ramp.interpolation = 'CONSTANT'
        n.link(r, ramp.inputs[0])
        e = ramp.color_ramp.elements
        while len(e) < len(chips):
            e.new(.5)
        for i, h in enumerate(chips):
            e[i].position = i / len(chips)
            e[i].color = (*srgb(h), 1)
        chip = n.mix(n.math('MULTIPLY', n.noise(n.scale(28), 1, 5), .35), ramp.outputs[0], '#f4efe6')
        base = n.mix(shape, base, chip)
    n.finish(base, .25)


def linen(n):
    x, y = (n.node('SeparateXYZ', i, Vector=n.node('VectorMath', props={'operation': 'ADD'}, i0=n.pos, i1=n.node('VectorMath', props={'operation': 'SCALE'}, i0=n.node('TexNoise', 1, Vector=n.scale(3)), Scale=.02))) for i in (0, 1))
    k = 2 * math.pi * 34
    sx, sy = n.math('SINE', n.math('MULTIPLY', x, k / 2)), n.math('SINE', n.math('MULTIPLY', y, k / 2))
    over = n.math('GREATER_THAN', n.math('MULTIPLY', sx, sy), 0)
    warpt = n.math('ABSOLUTE', sx)
    weft = n.math('ABSOLUTE', sy)
    h = n.math('ADD', n.math('MULTIPLY', over, warpt), n.math('MULTIPLY', n.math('SUBTRACT', 1, over), weft))
    slub = n.math('ADD', n.noise(n.scale(2, 60), 1, 4, .7), n.noise(n.scale(60, 2), 1, 4, .7))
    n.bump(h, .8, .018)
    n.bump(n.noise(n.scale(1.6), 1, 4, .5, .5), .5, .08)
    c = n.mix(n.ramp(slub, [(.75, 0), (1.0, 1)]), '#cfc8bc', '#ebe6dc')
    n.finish(n.mix(n.math('MULTIPLY', n.ramp(h, [(0, 1), (.5, 0)]), .5), c, '#a39a8b'), 1)


def sand(n):
    ripple = n.node('TexWave', 1, Vector=n.scale(1, 1.0), Scale=1.1, Distortion=5.0, Detail=3.0, Detail_Scale=.8)
    grain = n.noise(n.scale(150), 1, 2, .8)
    lumps = n.noise(n.scale(6), 1, 6, .6)
    n.bump(ripple, .55, .16)
    n.bump(lumps, .4, .05)
    n.bump(grain, .8, .02)
    c = n.mix(n.ramp(grain, [(.3, 0), (.7, 1)]), '#c8ad84', '#efdcbb')
    n.finish(n.mix(n.math('MULTIPLY', n.ramp(n.noise(n.scale(110, move=(3, 3, 0)), 1, 1), [(.68, 0), (.72, 1)]), .6), c, '#7f6a4e'), 1)


def tiles(n):
    x, y = (n.node('SeparateXYZ', i, Vector=n.pos) for i in (0, 1))
    k = 3
    cx, cy = (n.math('MULTIPLY', n.math('ADD', a, 1), k) for a in (x, y))
    rnd = n.node('TexWhiteNoise', props={'noise_dimensions': '2D'}, Vector=n.node('CombineXYZ', X=n.math('FLOOR', cx), Y=n.math('FLOOR', cy)))
    e = n.math('MAXIMUM', *(n.math('ABSOLUTE', n.math('SUBTRACT', n.math('FRACT', a), .5)) for a in (cx, cy)))
    joint = n.ramp(e, [(.468, 0), (.482, 1)])
    n.bump(n.ramp(e, [(.44, 1), (.482, 0)]), 1, .035)
    n.bump(n.noise(n.scale(2.6), 1, 3, .5, .4), .35, .06)
    c = n.mix(rnd, '#dcd9d4', '#efede9')
    c = n.mix(n.math('MULTIPLY', n.noise(n.scale(5), 1, 6, .6), .3), c, '#cfcac3')
    n.finish(n.mix(joint, c, '#a7a19a'), .2)


ALL = dict(plaster=plaster, concrete=concrete, travertine=travertine, marble=marble, slate=slate, wood=wood, walnut=walnut,
           terrazzo=terrazzo, linen=linen, sand=sand, tiles=tiles)
# Sides that already repeat exactly: (left-right, top-bottom).
EXACT = {'wood': (False, True), 'walnut': (False, True), 'tiles': (True, True)}


def render(name):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine, s.cycles.samples, s.cycles.use_denoising = 'CYCLES', SAMPLES, True
    s.view_settings.view_transform = 'Standard'
    ex, ey = EXACT.get(name, (False, False))
    w, h = SIZE + (0 if ex else EDGE), SIZE + (0 if ey else EDGE)
    s.render.resolution_x, s.render.resolution_y = w, h
    s.render.filepath = f'/tmp/mat-{name}.png'
    bpy.ops.mesh.primitive_plane_add(size=6)
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    ALL[name](Nodes(mat))
    bpy.context.object.data.materials.append(mat)
    cam = bpy.data.cameras.new('c')
    cam.type, cam.ortho_scale = 'ORTHO', 2 * max(w, h) / SIZE
    co = bpy.data.objects.new('c', cam)
    co.location = ((w - SIZE) / SIZE, -(h - SIZE) / SIZE, 5)
    bpy.context.collection.objects.link(co)
    s.camera = co
    sun = bpy.data.lights.new('s', 'SUN')
    sun.energy, sun.angle = 2.0, .2
    so = bpy.data.objects.new('s', sun)
    from mathutils import Vector
    so.rotation_euler = Vector((.7, -.45, .6)).to_track_quat('Z', 'Y').to_euler()
    bpy.context.collection.objects.link(so)
    s.world = bpy.data.worlds.new('w')
    s.world.use_nodes = True
    s.world.node_tree.nodes['Background'].inputs[0].default_value = (1, 1, 1, 1)
    s.world.node_tree.nodes['Background'].inputs[1].default_value = .6
    bpy.ops.render.render(write_still=True)
    a = np.asarray(Image.open(s.render.filepath).convert('RGB')).astype(np.float32)
    # Fade each open edge into the strip rendered beyond the opposite one.
    t = np.linspace(0, 1, EDGE)
    t = t * t * (3 - 2 * t)
    if not ex:
        a[:, :EDGE] = a[:, :EDGE] * t[None, :, None] + a[:, SIZE:] * (1 - t)[None, :, None]
        a = a[:, :SIZE]
    if not ey:
        a[:EDGE] = a[:EDGE] * t[:, None, None] + a[SIZE:] * (1 - t)[:, None, None]
        a = a[:SIZE]
    Image.fromarray(a.clip(0, 255).astype(np.uint8)).save(f'{OUT}/{name}.webp', quality=93, method=6)
    print(name, a.mean((0, 1)).round())


for name in sys.argv[2:] or ALL:
    render(name)
