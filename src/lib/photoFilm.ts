/** Shader code shared by all studio photos: what film or a sensor does to the light of a scene. */
export const FILM = /* glsl */ `
vec3 encode(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(max(c, 1e-5), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

vec4 develop(vec3 c) {
  // Bright spots roll off softly, as on film; everything darker keeps its true color.
  c = mix(c, 0.7 + 0.3 * (1.0 - exp(-(c - 0.7) / 0.3)), step(0.7, c));
  // Fine grain, as in any photo; it also hides the steps between neighbouring tones on the wall.
  vec3 seed = fract(vec3(gl_FragCoord.xyx) * 0.1031);
  seed += dot(seed, seed.yzx + 33.33);
  float grain = fract((seed.x + seed.y) * seed.z) - 0.5;
  return vec4(encode(c) + grain * 2.4 / 255.0, 1.0);
}`;
