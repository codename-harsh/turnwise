/**
 * The clinic's display board as a material: a grid of round lights, drawn by one small shader.
 * It opens the site, covers the change from page to page, and is the wall at the end of the landing page.
 */
const VERTEX = 'attribute vec2 a; void main() { gl_Position = vec4(a, 0., 1.); }';
const FRAGMENT = `
precision highp float;
uniform vec2 uSize, uCells, uOrigin, uPointer;
uniform float uPitch, uCover, uTime, uGlow, uRipple;
uniform vec2 uRippleAt;
uniform sampler2D uText;
const vec3 MINT = vec3(.22, .949, .647), GROUND = vec3(.039, .047, .043);
float noise(vec2 c) { return fract(sin(dot(c, vec2(12.99, 78.23))) * 43758.55); }
void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y), cell = floor(p / uPitch), middle = (cell + .5) * uPitch;
  float d = length(p - middle) / uPitch, soft = 1.2 / uPitch;
  float text = texture2D(uText, (cell + .5) / uCells).a;
  if (uCover >= 0.) {
    // Every light switches on a little later the further it is from where it started, until there is no gap left.
    float wait = length(middle - uOrigin) / length(uSize) + noise(cell) * .12;
    float on = clamp((uCover * 1.5 - wait) / .38, 0., 1.);
    float ground = 1. - smoothstep(on * .78 - soft, on * .78, d);
    float light = max(text * smoothstep(.6, 1., on), 1. - smoothstep(.1, .75, on)) * (1. - smoothstep(.4 - soft, .4, d));
    gl_FragColor = vec4(mix(GROUND, MINT, light), 1.) * ground * step(.001, on);
    return;
  }
  float near = uGlow * exp(-pow(length(middle - uPointer) / (uPitch * 9.), 2.));
  float ring = uRipple < 0. ? 0. : exp(-pow((length(middle - uRippleAt) - uRipple * 900.) / 46., 2.)) * exp(-uRipple * 1.6);
  float drift = .5 + .5 * sin(cell.x * .11 + cell.y * .17 - uTime * 1.1);
  float level = clamp(text * (.8 + .2 * drift) + (near * .75 + ring) * (.55 + .45 * noise(cell)) + .05, 0., 1.);
  float radius = .26 + .16 * level;
  gl_FragColor = vec4(mix(GROUND, MINT, level * (1. - smoothstep(radius - soft, radius, d))), 1.);
}`;

export interface Led {
  resize(): void;
  /** Text in lights, as large as fits. `share` leaves room around it: 0.5 is half of that size. */
  write(lines: string[], share?: number): void;
  /** `cover` from 0, nothing, to 1, the whole screen. Leave it out for the wall. */
  draw(state: { cover?: number; origin?: [number, number]; pointer?: [number, number]; glow?: number; time?: number; ripple?: number; rippleAt?: [number, number] }): void;
  dispose(): void;
}

/** Null when the browser has no WebGL. Every use has a plain version without it. */
export function createLed(canvas: HTMLCanvasElement, pitchCss: number): Led | null {
  const gl = canvas.getContext('webgl', { antialias: false, premultipliedAlpha: true });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  // One triangle that is larger than the screen.
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, 'a');
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [key, value] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST]] as const) gl.texParameteri(gl.TEXTURE_2D, key, value);

  const at = (name: string) => gl.getUniformLocation(program, name);
  const [size, cells, pitchAt, origin, pointer, cover, time, glow, ripple, rippleAt] = ['uSize', 'uCells', 'uPitch', 'uOrigin', 'uPointer', 'uCover', 'uTime', 'uGlow', 'uRipple', 'uRippleAt'].map(at) as WebGLUniformLocation[];
  // One light needs a few pixels, not a retina screen full of them.
  const scale = Math.min(devicePixelRatio, 1.5);
  const paper = document.createElement('canvas'), pen = paper.getContext('2d', { willReadFrequently: true })!;
  let lines: string[] = [''], share = 1;

  const print = () => {
    const columns = Math.max(1, Math.ceil(canvas.width / (pitchCss * scale))), rows = Math.max(1, Math.ceil(canvas.height / (pitchCss * scale)));
    paper.width = columns;
    paper.height = rows;
    const face = (px: number) => { pen.font = `800 ${px}px 'Anek Latin Variable', sans-serif`; pen.fontStretch = 'condensed'; };
    face(100);
    const widest = Math.max(1, ...lines.map((l) => pen.measureText(l).width));
    const px = Math.min((columns * 0.92 * 100) / widest, (rows * 0.9) / (lines.length * 0.86)) * share;
    face(px);
    pen.textAlign = 'center';
    pen.textBaseline = 'middle';
    pen.fillStyle = '#fff';
    lines.forEach((l, i) => pen.fillText(l, columns / 2, rows / 2 + (i - (lines.length - 1) / 2) * px * 0.86 + px * 0.06));
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, paper);
    gl.uniform2f(cells!, columns, rows);
  };
  return {
    resize() {
      canvas.width = Math.round(canvas.clientWidth * scale);
      canvas.height = Math.round(canvas.clientHeight * scale);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(size!, canvas.width, canvas.height);
      gl.uniform1f(pitchAt!, pitchCss * scale);
      print();
    },
    write(next, part = 1) { lines = next; share = part; print(); },
    draw(s) {
      const [ox, oy] = s.origin ?? [0, 0], [px, py] = s.pointer ?? [0, 0], [rx, ry] = s.rippleAt ?? [0, 0];
      gl.uniform2f(origin!, ox * scale, oy * scale);
      gl.uniform2f(pointer!, px * scale, py * scale);
      gl.uniform2f(rippleAt!, rx * scale, ry * scale);
      gl.uniform1f(cover!, s.cover ?? -1);
      gl.uniform1f(glow!, s.glow ?? 0);
      gl.uniform1f(time!, s.time ?? 0);
      gl.uniform1f(ripple!, s.ripple ?? -1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    // Browsers allow only a few 3D contexts at a time, so each one is given back at once.
    dispose() { gl.getExtension('WEBGL_lose_context')?.loseContext(); },
  };
}

export const calm = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;
