import {
  AdditiveBlending, AmbientLight, BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, Group, LineBasicMaterial, LineSegments, Mesh, MeshLambertMaterial,
  Object3D, PerspectiveCamera, Raycaster, Scene, SphereGeometry, SpotLight, Vector2, Vector3, WebGLRenderer,
} from 'three';
import * as vanta from 'vanta/dist/vanta.net.min.js';

// An old module format: depending on the bundler the function is one level deeper.
const createNet = vanta.default.default ?? vanta.default;

const CONNECTED = 21, CUT = 0.01;

/**
 * Vanta's NET as the clinic's phones and the internet between them. Vanta expects the whole of an old three.js.
 * It gets only the parts it uses, from the copy the 3D room already loaded, and the one name that has changed since.
 */
export function createNetwork(el: HTMLElement): { connect(share: number): void; destroy(): void } {
  const net = createNet({
    el,
    THREE: {
      AdditiveBlending, AmbientLight, BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, Group, LineBasicMaterial, LineSegments, Mesh, MeshLambertMaterial,
      Object3D, PerspectiveCamera, Raycaster, Scene, SphereGeometry, SpotLight, Vector2, Vector3, WebGLRenderer, VertexColors: true,
    },
    mouseControls: true, touchControls: false, color: 0x38f2a5, backgroundColor: 0x0a0c0b, points: 9, maxDistance: CONNECTED, spacing: 17,
    // More than one light pixel per screen pixel is not worth it behind text.
    scale: Math.max(1, devicePixelRatio),
  });
  return {
    connect(share) { net.options.maxDistance = CUT + (CONNECTED - CUT) * share; },
    destroy() {
      // Vanta forgets its renderer without giving the 3D context back, and browsers allow only a few.
      const { renderer } = net;
      net.destroy();
      renderer?.dispose();
      renderer?.forceContextLoss();
    },
  };
}
