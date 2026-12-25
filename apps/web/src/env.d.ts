declare const __PREVIEW__: boolean;

/** Vanta ships no types. This is the part we use. */
declare module 'vanta/dist/vanta.net.min.js' {
  import type { WebGLRenderer } from 'three';
  type Create = (options: Record<string, unknown>) => { options: { maxDistance: number }; renderer?: WebGLRenderer; destroy(): void };
  const create: Create & { default?: Create };
  export default create;
}
