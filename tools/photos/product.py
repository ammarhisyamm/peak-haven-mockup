"""Photographs the app's own 3D products with Cycles: python3 product.py GEO_DIR OUT_DIR ID... [size=1200] [samples=28] [look]

GEO_DIR holds presets.json (the products of src/constants/presets) and one json per product: the meshes the app builds
for it in photo mode, in world space, each with base64 `v`, `n`, `uv`, `ix` arrays, its material `groups` and the
settings of its materials `m`. Like shot.py, every surface is rendered with its own share
of the light, so the app can put any design and color in the picture; here the shares are table, wall, product and shine.
Beside the two renders it writes ID.json: where the camera was, so the app can draw the same product in the same place.

Units: products are scaled to about 5 high. They stand on z = 0 and face -Y.
"""
import base64, json, math, os, sys, time
import bpy
import numpy as np
from PIL import Image
from mathutils import Vector

args = sys.argv[1:]
GEO, OUT = args[0], args[1]
opts = dict(a.split('=') for a in args[2:] if '=' in a)
IDS = [a for a in args[2:] if '=' not in a and a != 'look']
SIZE, SAMPLES, LOOK = int(opts.get('size', 1200)), int(opts.get('samples', 28)), 'look' in args
ALBEDO = .8
LIMITS = dict(shine=2.5, table=1.6, wall=1.6, print=1.6)

HANG = {'t-shirt', 'hoodie', 'polo', 'tank-top', 'sweatpants', 'shorts', 'apron', 'tote-bag', 'poster', 'frame', 'lanyard', 'hanging-box'}
FLAT = {'paper', 'card', 'envelope', 'label', 'insert', 'label-roll', 'peel-sticker', 'magazine', 'book', 'notebook'}
# These stand up in the app and are photographed lying down.
LAID = {'label', 'magazine', 'book', 'notebook'}
BOXES = {'tuck-end', 'gift-box', 'lid-box', 'window-box', 'handle-box', 'hex-box', 'clear-box', 'sleeve-box', 'display-box', 'takeout-box', 'paper-bag', 'food-container', 'perfume-bottle', 'jerry-can', 'mailer'}
LOW_TURN = {'phone', 'tablet', 'laptop', 'watch', 'phone-case', 'calendar', 'sign', 'banner', 'billboard', 'hat'}


MEND = {'tank-top': 8}


def style(p, size):
    """Scene, turn of the product (degrees) and height of the camera (degrees above the horizon)."""
    k = p['kind']
    w, h, d = size
    if k in HANG:
        return 'hang', 0, 0
    if k == 'vial-kit':
        return 'top', 0, 40
    if k == 'vial-gift':
        return 'top', 0, 55
    if k in ('insert', 'label-roll'):
        return 'top', -28, 40
    if k in FLAT:
        return 'top', -14, 62
    if k in BOXES:
        low = h < .75 * max(w, d)
        return 'stand', -28, 24 if low else 9
    if k in ('brochure', 'folder'):
        return 'stand', -22, 16
    if k in LOW_TURN:
        return 'stand', -20 if k != 'hat' else -16, 8
    return 'stand', 0, 5


def dec(s, t):
    return np.frombuffer(base64.b64decode(s), t)


def main(pid):
    p = PRESETS[pid]
    parts = json.load(open(f'{GEO}/{pid}.json'))
    bpy.ops.wm.read_factory_settings(use_empty=True)
    S = bpy.context.scene
    S.render.engine = 'CYCLES'
    C = S.cycles
    C.samples, C.use_adaptive_sampling, C.adaptive_threshold = SAMPLES, True, .03
    C.max_bounces, C.transmission_bounces, C.glossy_bounces, C.diffuse_bounces, C.transparent_max_bounces = 14, 12, 5, 3, 24
    C.caustics_reflective = C.caustics_refractive = False
    C.blur_glossy, C.sample_clamp_indirect = .6, 6
    C.use_denoising, C.denoiser = True, 'OPENIMAGEDENOISE'
    S.render.use_persistent_data = True
    S.view_settings.view_transform = 'Raw'
    S.render.image_settings.file_format = 'OPEN_EXR'
    S.render.image_settings.color_mode = 'RGB'
    S.render.image_settings.color_depth = '16'

    # ------------------------------------------------------------ materials
    def material(name):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        return m, m.node_tree.nodes, m.node_tree.links

    tinted = {'table': [], 'wall': [], 'print': []}

    def principled(name, rough, spec=.5, metallic=0, share=None, coat=0):
        m, n, _ = material(name)
        b = n['Principled BSDF']
        b.inputs['Roughness'].default_value = rough
        b.inputs['Specular IOR Level'].default_value = spec
        b.inputs['Metallic'].default_value = metallic
        b.inputs['Coat Weight'].default_value = coat
        b.inputs['Coat Roughness'].default_value = .3
        b.inputs['Base Color'].default_value = (.9, .9, .9, 1)
        if share:
            tinted[share].append(b.inputs['Base Color'])
        return m

    def bump(m, scale, strength, detail=4, distance=.02):
        n, l = m.node_tree.nodes, m.node_tree.links
        co, nz, bp = (n.new('ShaderNode' + t) for t in ('TexCoord', 'TexNoise', 'Bump'))
        nz.inputs['Scale'].default_value, nz.inputs['Detail'].default_value = scale, detail
        bp.inputs['Strength'].default_value, bp.inputs['Distance'].default_value = strength, distance
        l.new(co.outputs['Object'], nz.inputs['Vector'])
        l.new(nz.outputs[0], bp.inputs['Height'])
        l.new(bp.outputs[0], n['Principled BSDF'].inputs['Normal'])
        return m

    def clear(name, solid):
        """Glass. `solid`: a full bottle, which bends light as one piece; otherwise a thin wall that only reflects.
        Shadows pass through both, which keeps the picture clean."""
        m, n, l = material(name)
        n.remove(n['Principled BSDF'])
        out, lp, mix, through = n['Material Output'], n.new('ShaderNodeLightPath'), n.new('ShaderNodeMixShader'), n.new('ShaderNodeBsdfTransparent')
        if solid:
            body = n.new('ShaderNodeBsdfGlass')
            body.inputs['IOR'].default_value = 1.38
            body.inputs['Roughness'].default_value = 0
            through.inputs[0].default_value = (.93, .93, .93, 1)
        else:
            body, fr, glossy, empty = n.new('ShaderNodeMixShader'), n.new('ShaderNodeMapRange'), n.new('ShaderNodeBsdfGlossy'), n.new('ShaderNodeBsdfTransparent')
            # Reflects alike from both sides, more so at a flat angle.
            facing, power = n.new('ShaderNodeLayerWeight'), n.new('ShaderNodeMath')
            power.operation = 'POWER'
            power.inputs[1].default_value = 4.5
            fr.inputs['To Min'].default_value = .045
            l.new(facing.outputs['Facing'], power.inputs[0])
            l.new(power.outputs[0], fr.inputs['Value'])
            glossy.inputs['Roughness'].default_value = .02
            glossy.inputs['Color'].default_value = (1, 1, 1, 1)
            empty.inputs[0].default_value = (.985, .985, .985, 1)
            l.new(fr.outputs[0], body.inputs[0])
            l.new(empty.outputs[0], body.inputs[1])
            l.new(glossy.outputs[0], body.inputs[2])
        pick = n.new('ShaderNodeMath')
        pick.operation = 'MAXIMUM'
        l.new(lp.outputs['Is Shadow Ray'], pick.inputs[0])
        l.new(lp.outputs['Is Diffuse Ray'], pick.inputs[1])
        l.new(pick.outputs[0], mix.inputs[0])
        l.new(body.outputs[0], mix.inputs[1])
        l.new(through.outputs[0], mix.inputs[2])
        l.new(mix.outputs[0], out.inputs['Surface'])
        return m

    has_glass = False

    def surface(i, j, m):
        nonlocal has_glass
        if m['glass']:
            has_glass = True
            return clear(f'glass{i}{j}', m['opacity'] >= .18)
        if m['transparent'] and m['opacity'] < 1 or m['type'] == 'MeshBasicMaterial':
            has_glass = True
            return clear(f'film{i}{j}', False)
        if m['metal'] > .4:
            return bump(principled(f'metal{i}{j}', max(m['rough'], .22), .5, 1), 26, .03, 8)
        rough = m['rough'] if m['rough'] is not None else .7
        fabric = m.get('nmap') or p['kind'] in HANG and rough > .84
        out = principled(f'paint{i}{j}', max(rough * .72, .18) if not fabric else .95, .25 if fabric else .4, share='print', coat=min(m.get('coat') or 0, .25))
        if m.get('nmap') and p['kind'] not in MEND:
            path = f'/tmp/nmap-{pid}.png'
            open(path, 'wb').write(base64.b64decode(m['nmap'].split(',')[1]))
            n, l = out.node_tree.nodes, out.node_tree.links
            tx, nm = n.new('ShaderNodeTexImage'), n.new('ShaderNodeNormalMap')
            tx.image = bpy.data.images.load(path)
            tx.image.colorspace_settings.name = 'Non-Color'
            nm.inputs['Strength'].default_value = 1
            l.new(tx.outputs[0], nm.inputs['Color'])
            l.new(nm.outputs[0], n['Principled BSDF'].inputs['Normal'])
        elif not fabric:
            bump(out, 55, .03)
        if m.get('alpha'):
            # A window cut out of the board.
            path = f'/tmp/alpha-{pid}.png'
            open(path, 'wb').write(base64.b64decode(m['alpha'].split(',')[1]))
            tx = out.node_tree.nodes.new('ShaderNodeTexImage')
            tx.image = bpy.data.images.load(path)
            tx.image.colorspace_settings.name = 'Non-Color'
            out.node_tree.links.new(tx.outputs[0], out.node_tree.nodes['Principled BSDF'].inputs['Alpha'])
        return out

    # ------------------------------------------------------------ product
    def lay(v):
        return np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1) if p['kind'] in LAID else v

    raw = [lay(dec(o['v'], np.float32).reshape(-1, 3)) for o in parts]
    # Down on the table and in the middle of it again.
    drop = [0, 0]
    if p['kind'] in LAID:
        q = np.concatenate(raw)
        drop = [-float(q[:, 1].min()), -float(q[:, 2].min() + q[:, 2].max()) / 2]
        raw = [v + (0, *drop) for v in raw]
    every = np.concatenate(raw)
    lo, hi = every.min(0), every.max(0)
    w, h, d = hi - lo
    scene, turn, pitch = style(p, (w, h, d))
    scale = 5 / max(h, w / 1.35, d / 1.35)
    if scene == 'top':
        scale = 6 / max(w, d, h)
    a = math.radians(turn)

    def place(v):
        x, y, z = v[:, 0], v[:, 1], v[:, 2]
        # The app's turn round y, then its (x, y up, z near) to (x, -near, up).
        rx, rz = x * math.cos(a) + z * math.sin(a), -x * math.sin(a) + z * math.cos(a)
        return np.stack([rx, -rz, y], 1)

    def slab(name, verts, faces, mat, smooth=False):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(verts, [], faces)
        mesh.materials.append(mat)
        if smooth:
            mesh.polygons.foreach_set('use_smooth', [True] * len(faces))
        o = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(o)
        return o

    # Things on the wall hang at eye height; the floor is out of the picture.
    lift = 6 if scene == 'hang' else 0
    for i, o in enumerate(parts):
        v = place(raw[i]) * scale
        v[:, 2] += lift
        ix = dec(o['ix'], np.uint32).reshape(-1, 3).astype(np.int32)
        if o['flip']:
            ix = ix[:, ::-1]
        mi = np.zeros(len(ix), np.int32)
        for start, count, k in o['groups']:
            mi[start // 3:(start + (count or 0)) // 3 if count else None] = k
        ok = (ix[:, 0] != ix[:, 1]) & (ix[:, 1] != ix[:, 2]) & (ix[:, 0] != ix[:, 2])
        ix, mi = ix[ok], mi[ok]
        if not len(ix):
            continue
        mesh = bpy.data.meshes.new(f'part{i}')
        mesh.vertices.add(len(v))
        mesh.vertices.foreach_set('co', v.astype(np.float32).ravel())
        mesh.loops.add(len(ix) * 3)
        mesh.loops.foreach_set('vertex_index', ix.ravel())
        mesh.polygons.add(len(ix))
        mesh.polygons.foreach_set('loop_start', np.arange(len(ix)) * 3)
        mesh.polygons.foreach_set('material_index', mi)
        mesh.polygons.foreach_set('use_smooth', [True] * len(ix))
        uv = dec(o['uv'], np.float32).reshape(-1, 2).copy()
        if any(m.get('nmap') and m.get('flipY') is False for m in o['m']):
            uv[:, 1] = 1 - uv[:, 1]
        mesh.uv_layers.new(name='uv').data.foreach_set('uv', uv[ix.ravel()].ravel())
        for j, m in enumerate(o['m']):
            mesh.materials.append(surface(i, j, m))
        mesh.update()
        mesh.validate()
        if o['n'] and len(mesh.polygons) == len(ix) and p['kind'] not in MEND:
            nn = place(lay(np.nan_to_num(dec(o['n'], np.float32)).reshape(-1, 3)))
            # Corners without a normal of their own get the one of their face.
            nn[np.linalg.norm(nn, axis=1) < .5] = 0
            faces = np.zeros_like(nn)
            cross = np.cross(v[ix[:, 1]] - v[ix[:, 0]], v[ix[:, 2]] - v[ix[:, 0]])
            for c in range(3):
                np.add.at(faces, ix[:, c], cross)
            against = (nn * faces).sum(1) < 0
            if against.mean() < .1:
                nn[against] = 0
            mesh.normals_split_custom_set_from_vertices(nn.tolist())
        obj = bpy.data.objects.new(f'part{i}', mesh)
        bpy.context.collection.objects.link(obj)
        if p['kind'] in MEND:
            # The cloth of this model has scars.
            obj.modifiers.new('weld', 'WELD').merge_threshold = .002
            g = obj.modifiers.new('iron', 'SMOOTH')
            g.factor, g.iterations = .5, MEND[p['kind']]
        if p['kind'] == 'shorts':
            # Its front seam is torn open: a strip of cloth right behind it.
            rows = []
            for q in np.linspace(.4, .93, 16):
                close = (np.abs(v[:, 2] - lift - q * v[:, 2].max() + q * lift) < .12) & (np.abs(v[:, 0]) < .3) & (np.abs(v[:, 0]) > .03)
                if close.any():
                    rows.append((np.percentile(v[close, 1], 25) + .1, lift + q * (v[:, 2].max() - lift)))
            strip = [(x, y, z) for y, z in rows for x in (-.16, .16)]
            slab('strip', strip, [(2 * r, 2 * r + 1, 2 * r + 3, 2 * r + 2) for r in range(len(rows) - 1)], mesh.materials[0], True)
    pts = place(every) * scale + (0, 0, lift)
    near, far, wide, high = -pts[:, 1].min(), pts[:, 1].max(), np.abs(pts[:, 0]).max(), pts[:, 2].max()

    # ------------------------------------------------------------ set
    table = bump(principled('table', .24 if scene == 'stand' else .42, .16 if scene == 'stand' else .3, share='table'), 7, .06, 9)
    wall = principled('wall', .95, .1, share='wall')
    B = 60
    if scene == 'stand':
        back = max(far + 2.6, 4.6)
        slab('table', [(-B, -B, 0), (B, -B, 0), (B, back, 0), (-B, back, 0), (-B, back, -14), (B, back, -14)], [(0, 1, 2, 3), (3, 2, 5, 4)], table)
        y = back + 9
        slab('wall', [(-B, y, -30), (B, y, -30), (B, y, 60), (-B, y, 60)], [(0, 1, 2, 3)], wall)
    elif scene == 'top':
        slab('table', [(-B, -B, 0), (B, -B, 0), (B, B, 0), (-B, B, 0)], [(0, 1, 2, 3)], table)
    else:
        y = far + .12
        slab('wall', [(-B, y, -30), (B, y, -30), (B, y, 60), (-B, y, 60)], [(0, 1, 2, 3)], bump(wall, 30, .04))

    # ------------------------------------------------------------ light
    def lamp(where, to, size, power):
        l = bpy.data.lights.new('lamp', 'AREA')
        l.shape, l.size, l.size_y, l.energy = 'RECTANGLE', *size, power
        o = bpy.data.objects.new('lamp', l)
        o.location = where
        o.rotation_euler = (Vector(to) - Vector(where)).to_track_quat('-Z', 'Y').to_euler()
        o.visible_camera = False
        bpy.context.collection.objects.link(o)

    world = bpy.data.worlds.new('w')
    S.world = world
    world.use_nodes = True

    def sky(v):
        world.node_tree.nodes['Background'].inputs[0].default_value = (v, v, v, 1)

    mid = high / 2
    if scene == 'stand':
        sky(.12 if not has_glass else .06)
        lamp((-8 - wide, -8 - near, mid + 2.6), (0, 0, mid), (3.2, 11), 1900)
        lamp((8.5 + wide, -6 - near, mid + 1.6), (0, 0, mid), (1.8, 10), 330)
        lamp((-1, -5, 13), (0, 0, 0), (9, 7), 560)
        lamp((0, -20, 6), (0, 0, mid), (8, 8), 380)
        lamp((-9, y - 8, 11), (-3, y, 3.2), (6, 6), 1700)
        lamp((9, y - 8, 9), (4, y, 2.2), (6, 6), 950)
        lamp((0, back + 2.2, max(7.8, high + 2)), (0, 0, 1), (9, 1.6), 380)
        if has_glass:
            black = principled('flag', 1, 0)
            black.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0, 0, 0, 1)
            for s in (-1, 1):
                x = s * (wide + 3.4)
                o = slab('flag', [(x, -1.5, -1), (x, 5, -1), (x, 5, 9), (x, -1.5, 9)], [(0, 1, 2, 3)], black)
                o.visible_camera = o.visible_diffuse = o.visible_shadow = o.visible_glossy = False
    elif scene == 'top':
        sky(.3)
        lamp((-10, 5, 9), (0, 0, 0), (3.5, 5), 2300)
        lamp((3, -8, 12), (0, 0, 0), (9, 7), 1150)
        lamp((9, 3, 6), (0, 0, 0), (2, 7), 260)
    else:
        sky(.24)
        m = lift + (high - lift) / 2
        lamp((-9, -9, m + 7), (0, 0, m), (3.6, 3.6), 2500)
        lamp((7, -12, m + 1), (0, 0, m), (6, 9), 700)
        lamp((0, -14, m - 2), (0, 0, m), (9, 5), 380)

    # ------------------------------------------------------------ camera
    dist = 24
    centre = (pts.min(0) + pts.max(0)) / 2
    tilt = math.radians(pitch)
    if scene == 'top':
        # Looks down at the product.
        eye = centre + dist * np.array([0, -math.cos(tilt), math.sin(tilt)])
        down = tilt
    else:
        # Straight ahead with the lens shifted, as a product photographer does: upright lines stay upright.
        eye = np.array([0, -dist, centre[2] + dist * math.tan(tilt)])
        down = 0
    fwd = np.array([0, math.cos(down), -math.sin(down)])
    up = np.array([0, math.sin(down), math.cos(down)])
    rel = pts - eye
    z = rel @ fwd
    px, py = rel[:, 0] / z, rel @ up / z
    (l, r), (b, t) = (px.min(), px.max()), (py.min(), py.max())
    pw, ph = r - l, t - b
    room = 1.3 if scene != 'hang' else 1.24
    want = pw / ph
    aspect = min((.8, 1, 1.25, 1.5), key=lambda c: max(ph * room, pw * room / c) * max(pw * room, ph * room * c))
    vh = max(ph * room, pw * room / aspect)
    cy = (b + t) / 2 + (0 if scene == 'top' else .035 * vh if scene == 'stand' else 0)
    cx = (l + r) / 2
    cam = bpy.data.cameras.new('cam')
    co = bpy.data.objects.new('cam', cam)
    bpy.context.collection.objects.link(co)
    S.camera = co
    co.location = eye
    co.rotation_euler = (math.pi / 2 - down, 0, 0)
    cam.sensor_fit, cam.sensor_height = 'VERTICAL', 24
    cam.lens = 24 / vh
    # Shifts are counted in the longer side... of the fitted one, so in heights here.
    cam.shift_x, cam.shift_y = cx / vh, cy / vh
    cam.clip_end = 500
    S.render.resolution_x, S.render.resolution_y = (SIZE, round(SIZE / aspect)) if aspect >= 1 else (round(SIZE * aspect), SIZE)
    json.dump(dict(aspect=aspect, view=[round(float(q), 5) for q in (cx, cy, vh)], eye=[round(float(eye[0]), 4), round(float(eye[2]), 4), round(float(-eye[1]), 4)],
                   down=round(down, 5), turn=round(a, 5), scale=round(float(scale), 5), lift=lift, lay=drop if p['kind'] in LAID else None, scene=scene), open(f'{OUT}/{pid}.json', 'w'))

    def render(name):
        S.render.filepath = f'{OUT}/{pid}-{name}.exr'
        s = time.time()
        bpy.ops.render.render(write_still=True)
        return round(time.time() - s)

    def paint(table_c, wall_c, print_c):
        for sockets, c in ((tinted['table'], table_c), (tinted['wall'], wall_c), (tinted['print'], print_c)):
            for s in sockets:
                s.default_value = (*c, 1)

    q, o3 = ALBEDO, (0, 0, 0)
    if LOOK:
        paint((.05, .15, .5), (.4, .47, .8), (.75, .75, .74))
        took = render('look')
    else:
        paint((q, 0, 0), (0, q, 0), (0, 0, q))
        # Glass needs a longer exposure than paper to come out clean.
        C.samples = SAMPLES if has_glass else round(SAMPLES * .6)
        took = render('a')
        paint(o3, o3, o3)
        C.samples = SAMPLES if has_glass else SAMPLES // 3
        took = (took, render('b'))
        pack(pid)
    print(pid, p['kind'], scene, aspect, took, 's', flush=True)


def load(path):
    i = bpy.data.images.load(path)
    w, h = i.size
    a = np.empty(w * h * 4, np.float32)
    i.pixels.foreach_get(a)
    return a.reshape(h, w, 4)[::-1, :, :3]


def pack(pid):
    """Grey webp pictures, one per share: light / limit, square root, with a little noise against steps in soft gradients."""
    a, b = (load(f'{OUT}/{pid}-{n}.exr') for n in 'ab')
    shine = b[..., 0]
    layers = dict(shine=shine, **{k: np.maximum(a[..., i] - shine, 0) / ALBEDO for i, k in enumerate(('table', 'wall', 'print'))})
    if 'stand' == json.load(open(f'{OUT}/{pid}.json'))['scene']:
        # Seen this flat, the table mirrors so much wall that it loses its own color; a polarising filter would do this.
        t = np.clip((layers['table'] - .1) / .2, 0, 1)
        layers['wall'] = layers['wall'] * (1 - .72 * t * t * (3 - 2 * t))
    rng = np.random.default_rng(1)
    for k, v in layers.items():
        q = np.sqrt(np.clip(v / LIMITS[k], 0, 1)) * 255
        q = np.where(q > .4, q + rng.uniform(-.6, .6, q.shape), q)
        Image.fromarray(np.clip(np.round(q), 0, 255).astype('uint8'), 'L').save(f'{OUT}/{pid}-{k}.webp', quality=92, method=6)
    os.remove(f'{OUT}/{pid}-a.exr')
    os.remove(f'{OUT}/{pid}-b.exr')


PRESETS = {p['id']: p for p in json.load(open(f'{GEO}/presets.json'))}
for i in IDS:
    if not LOOK and os.path.exists(f'{OUT}/{i}-shine.webp'):
        continue
    try:
        main(i)
    except Exception as e:
        print('FAILED', i, repr(e), flush=True)
