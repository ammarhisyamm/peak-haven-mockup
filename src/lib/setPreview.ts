import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { setSurroundings, shadowArea, shadowMaterial, ShadowBaker } from '../components/FloorShadow';
import { KEY_LIGHT } from './light';
import { buildSet, loadSet, type SetAssets } from './setBuilder';
import type { StudioSet } from './studioSets';

/**
 * Small pictures of studio sets, rendered with three.js from the same objects as the viewport.
 * One hidden renderer draws them one at a time between frames, so the page stays responsive.
 */

const WIDTH = 336;
const HEIGHT = 224;
const SAMPLES = 64;

interface Studio {
  gl: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  product: THREE.Mesh;
  bounds: THREE.Box3;
  baker: ShadowBaker;
  shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
}

let studio: Studio | null = null;

function openStudio(): Studio {
  if (studio) return studio;
  const gl = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  gl.setSize(WIDTH, HEIGHT, false);
  gl.toneMapping = THREE.NeutralToneMapping;
  const scene = new THREE.Scene();

  // A bright room with a softbox above and one on each side.
  const room = new THREE.Scene();
  room.background = new THREE.Color('#8f9196');
  const panel = (intensity: number, position: [number, number, number], size: [number, number]) => {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(...size),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(intensity, intensity, intensity), side: THREE.DoubleSide, toneMapped: false }),
    );
    mesh.position.set(...position);
    mesh.lookAt(0, 0, 0);
    room.add(mesh);
  };
  panel(1.7, [0, 6, 1], [7, 7]);
  panel(3, [-6, 2, 3], [2.4, 7]);
  panel(1.4, [4, 2.5, 7], [6, 4]);
  panel(0.9, [0, -3, 0.01], [14, 14]);
  const pmrem = new THREE.PMREMGenerator(gl);
  scene.environment = pmrem.fromScene(room).texture;
  pmrem.dispose();

  const key = new THREE.DirectionalLight('#ffffff', 0.8);
  key.position.copy(KEY_LIGHT);
  const fill = new THREE.DirectionalLight('#ffffff', 0.4);
  fill.position.set(1, 1.5, 6);
  scene.add(new THREE.AmbientLight('#ffffff', 0.25), key, fill);

  // A plain white pack stands in for the product, for scale.
  const product = new THREE.Mesh(
    new RoundedBoxGeometry(0.72, 1.6, 0.5, 3, 0.02).translate(0, 0.8, 0),
    new THREE.MeshStandardMaterial({ color: '#f7f6f4', roughness: 0.6 }),
  );
  product.rotation.y = -0.25;
  const bounds = new THREE.Box3(new THREE.Vector3(-0.36, 0, -0.25), new THREE.Vector3(0.36, 1.6, 0.25));
  const baker = new ShadowBaker(256, 16);
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(), shadowMaterial(baker));
  shadow.rotation.x = -Math.PI / 2;
  shadow.renderOrder = -1;
  const camera = new THREE.PerspectiveCamera(35, WIDTH / HEIGHT, 0.1, 100);
  camera.position.set(1.2, 1.9, 4.5);
  camera.lookAt(0, 0.74, 0);
  scene.add(product, shadow);
  studio = { gl, scene, camera, product, bounds, baker, shadow };
  return studio;
}

function render(set: StudioSet, assets: SetAssets): string {
  const { gl, scene, camera, product, bounds, baker, shadow } = openStudio();
  const built = buildSet(set, bounds, assets);
  scene.add(built.group);
  if (built.podium) scene.add(built.podium);
  built.updateTurn();
  try {
    const floorY = built.floorY;
    const area = shadowArea(built.bounds, floorY);
    baker.sync(built.podium ? [built.group, built.podium, product] : [built.group, product], area, built.light, 0);
    baker.quick.count = 0;
    baker.bake(gl, baker.quick, SAMPLES);
    baker.blur(gl, baker.quick);
    shadow.position.set(area.x, floorY + 0.002, area.y);
    shadow.scale.setScalar(area.z * 2);
    shadow.material.uniforms.uScale.value = baker.quick.scale;
    shadow.material.uniforms.uStrength.value = 0.9;
    setSurroundings(shadow.material, built.light, built.floorColor, built.roomLight);
    gl.render(scene, camera);
    return gl.domElement.toDataURL('image/jpeg', 0.88);
  } finally {
    scene.remove(built.group);
    if (built.podium) scene.remove(built.podium);
    built.dispose();
  }
}

const done = new Map<string, string>();
/** Enough for all scenes plus a good number of generated ones. */
const KEEP = 120;
const queue: { id: string; set: StudioSet; resolve: (url: string) => void; cancelled: boolean }[] = [];
let running = false;
let broken = false;

async function work() {
  const job = queue.shift();
  if (!job) {
    running = false;
    return;
  }
  if (!job.cancelled) {
    let url = done.get(job.id);
    if (!url && !broken) {
      try {
        url = render(job.set, await loadSet(job.set));
        done.set(job.id, url);
        if (done.size > KEEP) done.delete(done.keys().next().value!);
      } catch (error) {
        console.warn('This scene has no preview.', error);
        // Without a renderer every other one would fail too.
        broken = studio === null;
      }
    }
    if (url) job.resolve(url);
  }
  setTimeout(work, 12);
}

export function finishedPreview(id: string): string | null {
  return done.get(id) ?? null;
}

/** Asks for the picture of a set; returns a function that withdraws the request. */
export function requestPreview(id: string, set: StudioSet, resolve: (url: string) => void): () => void {
  const job = { id, set, resolve, cancelled: false };
  queue.push(job);
  if (!running) {
    running = true;
    setTimeout(work, 12);
  }
  return () => void (job.cancelled = true);
}
