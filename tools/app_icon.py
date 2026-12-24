"""Renders the MOQZUNO app icon with Cycles.

python3 tools/app_icon.py OUT.png SIZE SAMPLES YAW PITCH icon|small|bleed
icon: -13 5; small (16-96 px tabs): -7 3; bleed (home-screen icons that get masked): -9 4
"""
import bpy, math, sys
out, size, samples, yaw, pitch, mode = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5]), sys.argv[6]
bpy.ops.wm.read_factory_settings(use_empty=True)
S=bpy.context.scene; S.render.engine='CYCLES'; S.cycles.device='CPU'; S.cycles.samples=samples; S.cycles.use_denoising=True
S.render.resolution_x=S.render.resolution_y=size; S.render.film_transparent=True
S.view_settings.view_transform='Standard'
S.render.image_settings.file_format='PNG'; S.render.image_settings.color_mode='RGBA'; S.render.filepath=out
def lin(h): 
    v=[int(h[i:i+2],16)/255 for i in (1,3,5)]; return [((c+.055)/1.055)**2.4 if c>.04 else c/12.92 for c in v]+[1]
def mat(n,c,rough,coat):
    m=bpy.data.materials.new(n); m.use_nodes=True; b=m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value=lin(c); b.inputs['Roughness'].default_value=rough
    b.inputs['Coat Weight'].default_value=coat; b.inputs['Coat Roughness'].default_value=.02; return m
def curve(name,pts,ext,bev,z,m,res=16):
    c=bpy.data.curves.new(name,'CURVE'); c.dimensions='2D'; c.fill_mode='BOTH'; c.extrude=ext; c.bevel_depth=bev; c.bevel_resolution=res; c.offset=-bev
    s=c.splines.new('POLY'); s.points.add(len(pts)-1)
    for p,(x,y) in zip(s.points,pts): p.co=(x,y,0,1)
    s.use_cyclic_u=True; o=bpy.data.objects.new(name,c); o.location.z=z; bpy.context.collection.objects.link(o); c.materials.append(m)
    return o
root=bpy.data.objects.new('root',None); bpy.context.collection.objects.link(root)
# continuous-corner square (superellipse), side 2
n=4.6; sq=[]
for i in range(360):
    a=2*math.pi*i/360; c,s=math.cos(a),math.sin(a)
    sq.append((math.copysign(abs(c)**(2/n),c),math.copysign(abs(s)**(2/n),s)))
base=curve('base',sq,.06,.24,0,mat('ink','#151529',.22,1.0),24)
M=[(100,85),(342,85),(428,350),(512,85),(748,85),(748,570),(590,570),(590,272),(490,570),(352,570),(257,272),(257,570),(100,570)]
k={'icon':1.14,'small':1.42,'bleed':1.14}[mode]/648; dx={'icon':.1,'small':.03,'bleed':.05}[mode]; dy=.045; cx,cy=424,327.5
def rnd(pts,r):  # round the outline's corners a little, like moulded plastic
    out=[]
    for i,p in enumerate(pts):
        a,b=pts[i-1],pts[(i+1)%len(pts)]
        def to(q):
            d=math.hypot(q[0]-p[0],q[1]-p[1]); t=min(r/d,.4); return (p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t)
        s,e=to(a),to(b)
        for j in range(9):
            t=j/8; out.append(tuple((1-t)**2*s[q]+2*t*(1-t)*p[q]+t*t*e[q] for q in (0,1)))
    return out
pts=[((x-cx)*k+dx,-(y-cy)*k+dy) for x,y in rnd(M,16)]
m=curve('M',pts,.085,.03,.30+.085,mat('lime','#c0fa4a',.28,.6),8)
for o in (base,m): o.parent=root
if mode=='bleed': base.scale=(4,4,1)
root.rotation_euler=(math.radians(pitch),math.radians(yaw),0)
def area(loc,size,sizey,e,col=(1,1,1)):
    l=bpy.data.lights.new('a','AREA'); l.shape='RECTANGLE'; l.size=size; l.size_y=sizey; l.energy=e; l.color=col
    o=bpy.data.objects.new('a',l); o.location=loc; bpy.context.collection.objects.link(o)
    from mathutils import Vector
    o.rotation_euler=(Vector((0,0,.2))-Vector(loc)).to_track_quat('-Z','Y').to_euler()
area((-2.6,3.6,3.2),2.6,1.3,230)   # key, top left
area((3.8,.6,2.4),.7,3.2,90,(.93,.95,1))  # strip, right edge
area((0,-3.6,1.6),3,.6,35,(.85,.9,1)) # low rim
area((0,.5,7),3,3,110); bpy.context.collection.objects[-1].visible_glossy=False
w=bpy.data.worlds.new('w'); S.world=w; w.use_nodes=True; w.node_tree.nodes['Background'].inputs[0].default_value=(.75,.8,1,1); w.node_tree.nodes['Background'].inputs[1].default_value=.22
cam=bpy.data.cameras.new('c'); cam.type='PERSP'; cam.lens=85; co=bpy.data.objects.new('c',cam); co.location=(0,0,{'icon':5.55,'small':5.3,'bleed':5.0}[mode]); bpy.context.collection.objects.link(co); S.camera=co
bpy.ops.render.render(write_still=True)
