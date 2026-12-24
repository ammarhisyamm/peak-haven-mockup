import { Environment, Lightformer } from '@react-three/drei';

/**
 * Photo-studio lighting built in the scene: a light room with large softboxes, as used for product shots.
 * Nothing is downloaded, so it also stands in when an HDR environment can't be fetched.
 */
export default function StudioEnvironment({ intensity }: { intensity: number }) {
  return (
    <Environment resolution={512} frames={1} environmentIntensity={intensity}>
      <color attach="background" args={['#8f9196']} />
      {/* Overhead softbox: the main soft top light. */}
      <Lightformer form="rect" intensity={1.7} color="#ffffff" position={[0, 6, 1]} rotation-x={Math.PI / 2} scale={[7, 7, 1]} />
      {/* Tall strip on the left: the long highlight down bottles and cans. */}
      <Lightformer form="rect" intensity={5} color="#ffffff" position={[-6, 2, 3]} target={[0, 0.5, 0]} scale={[1.8, 7, 1]} />
      {/* Broader, weaker panel on the right. */}
      <Lightformer form="rect" intensity={1.2} color="#fff8ef" position={[6, 2, 2]} target={[0, 0.5, 0]} scale={[3.2, 6, 1]} />
      {/* Rim strips behind, so dark and clear edges separate from the background. */}
      <Lightformer form="rect" intensity={3} color="#ffffff" position={[-4, 2, -6]} target={[0, 0.5, 0]} scale={[1.4, 6, 1]} />
      <Lightformer form="rect" intensity={3} color="#f4f8ff" position={[4, 2, -6]} target={[0, 0.5, 0]} scale={[1.4, 6, 1]} />
      {/* Dark flags give glass and metal something to contrast with. */}
      <Lightformer form="rect" intensity={1} color="#24262b" position={[-2.2, 1.5, 7]} target={[0, 0.5, 0]} scale={[1.2, 7, 1]} />
      <Lightformer form="rect" intensity={1} color="#24262b" position={[7, 1.5, -2.5]} target={[0, 0.5, 0]} scale={[2, 7, 1]} />
      {/* Front fill, so the printed face reads clean and bright. */}
      <Lightformer form="rect" intensity={1.5} color="#ffffff" position={[2, 2.5, 8]} target={[0, 0.5, 0]} scale={[6, 4, 1]} />
      {/* Light floor bounce. */}
      <Lightformer form="rect" intensity={0.9} color="#ffffff" position={[0, -3, 0]} rotation-x={-Math.PI / 2} scale={[14, 14, 1]} />
    </Environment>
  );
}
