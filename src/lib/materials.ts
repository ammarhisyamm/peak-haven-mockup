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
export function makeGlass(color: string, opacity: number, edge = 0.45, roughness = 0.04): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    color,
    roughness,
    metalness: 0,
    ior: 1.5,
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
