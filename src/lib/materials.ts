import * as THREE from 'three';
import type { FinishId } from '../constants/presets';

/** How strongly each finish reflects the environment: coated stock catches light, kraft and board do not. */
const ENV_REFLECTION: Record<FinishId, number> = { matte: 0.8, glossy: 1.2, kraft: 0.7, corrugated: 0.7, metallic: 1.4 };

/** Clearcoat: a varnish layer on top of the print. Glossy stock is coated, board and kraft are not. */
const COAT: Record<FinishId, { clearcoat: number; roughness: number }> = {
  matte: { clearcoat: 0.15, roughness: 0.5 },
  glossy: { clearcoat: 0.9, roughness: 0.06 },
  kraft: { clearcoat: 0, roughness: 0.9 },
  corrugated: { clearcoat: 0, roughness: 0.95 },
  metallic: { clearcoat: 0.6, roughness: 0.14 },
};

export function applyCoat(material: THREE.MeshPhysicalMaterial, finish: FinishId) {
  const coat = COAT[finish];
  material.clearcoat = coat.clearcoat;
  material.clearcoatRoughness = coat.roughness;
  material.envMapIntensity = ENV_REFLECTION[finish];
}

/**
 * Clear or tinted glass and plastic. Plain opacity would fade reflections along with the body, so the
 * shader keeps highlights at full strength and darkens the edges, where real glass is thickest.
 * It is not transmissive, so exports keep a transparent background.
 */
export function makeGlass(color: string, opacity: number, edge = 0.45, roughness = 0.04, ior = 1.5): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    color,
    roughness,
    metalness: 0,
    ior,
    transparent: true,
    opacity,
    depthWrite: false,
    side: THREE.DoubleSide,
    envMapIntensity: 1.3,
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uEdge = { value: edge };
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'uniform float uEdge;\nvoid main() {')
      .replace(
        '#include <opaque_fragment>',
        `float facing = saturate( abs( dot( normal, normalize( vViewPosition ) ) ) );
        float rim = pow( 1.0 - facing, 2.5 ) * uEdge;
        float shine = max( totalSpecular.r, max( totalSpecular.g, totalSpecular.b ) );
        float alpha = clamp( diffuseColor.a + rim + shine, 0.0, 1.0 );
        vec3 edgeColor = diffuse * 0.32;
        outgoingLight = ( totalDiffuse * diffuseColor.a + edgeColor * rim + totalSpecular ) / max( alpha, 1e-3 );
        diffuseColor.a = alpha;
        #include <opaque_fragment>`,
      );
  };
  material.customProgramCacheKey = () => 'moqzuno-glass';
  return material;
}

/**
 * Lets the sides of a round product fall into shade, the way it looks between the panels of a photo studio.
 * `amount` is how much light is lost at the very edge.
 */
export function shadeEdges<T extends THREE.MeshPhysicalMaterial>(material: T, amount: number): T {
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `float turned = 1.0 - saturate( dot( normal, normalize( vViewPosition ) ) );
      outgoingLight *= 1.0 - ${amount.toFixed(3)} * smoothstep( 0.12, 1.0, turned );
      #include <opaque_fragment>`,
    );
  };
  material.customProgramCacheKey = () => `moqzuno-edges-${amount}`;
  return material;
}

let ribs: THREE.Texture | null = null;

/** Fine slanted ribs of moulded paper pulp or card, as light and dark. One repeat is ten ribs. */
export function ribbedTexture(): THREE.Texture {
  if (ribs) return ribs;
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const px = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = 186 + 62 * Math.sin(((x + y) / size) * Math.PI * 2 * 10);
      px.data.set([v, v, v, 255], (y * size + x) * 4);
    }
  }
  ctx.putImageData(px, 0, 0);
  ribs = new THREE.CanvasTexture(canvas);
  ribs.colorSpace = THREE.SRGBColorSpace;
  ribs.wrapS = ribs.wrapT = THREE.RepeatWrapping;
  ribs.anisotropy = 16;
  return ribs;
}

let depthShade: THREE.Texture | null = null;

/** Light at the top fading towards the bottom, for the inner walls of an open box. */
export function depthTexture(): THREE.Texture {
  if (depthShade) return depthShade;
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.35, '#a8a8a8');
  g.addColorStop(1, '#4c4c4c');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 256);
  depthShade = new THREE.CanvasTexture(canvas);
  depthShade.colorSpace = THREE.SRGBColorSpace;
  return depthShade;
}

let brushed: { map: THREE.Texture; rough: THREE.Texture } | null = null;

/** Fine scratches running round the metal, as on turned or rolled aluminium. */
function brushedTextures() {
  if (brushed) return brushed;
  const [w, h] = [512, 256];
  const draw = (low: number, high: number) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    const mid = Math.round((low + high) / 2);
    ctx.fillStyle = `rgb(${mid},${mid},${mid})`;
    ctx.fillRect(0, 0, w, h);
    let s = 7;
    const rand = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 2600; i++) {
      const v = Math.round(low + rand() * (high - low));
      ctx.fillStyle = `rgba(${v},${v},${v},${0.2 + rand() * 0.4})`;
      const [x, len, y] = [rand() * w, 40 + rand() * 260, rand() * h];
      for (const at of [x, x - w]) ctx.fillRect(at, y, len, 0.6 + rand() * 0.9);
    }
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(2, 1);
    t.anisotropy = 8;
    return t;
  };
  const map = draw(196, 255);
  map.colorSpace = THREE.SRGBColorSpace;
  brushed = { map, rough: draw(120, 255) };
  return brushed;
}

/** Brushed aluminium for crimp caps. */
export function makeAluminium(): THREE.MeshPhysicalMaterial {
  const { map, rough } = brushedTextures();
  return new THREE.MeshPhysicalMaterial({ color: '#eceef0', map, roughness: 0.46, roughnessMap: rough, metalness: 0.8, envMapIntensity: 1.3, vertexColors: true });
}
