import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { numberAt } from './number.ts';

/**
 * One scene and one camera move, both computed from a single number: scroll progress, 0 to 1.
 * Nothing here plays by itself in one direction, so scrolling up is the same film backwards.
 *
 *   0.00  a full waiting room, number 12
 *   0.20  chairs empty while the number climbs
 *   0.36  out through the window
 *   0.52  over the city, homes light up
 *   0.76  a phone on a balcony: leave at 6:40
 *   1.00  the way to the clinic, number 34
 */
const MINT = 0x38f2a5;
const WARM = 0xffcf9a;
const HAZE = 0x121b1c;
const GROUND = -4;
const TOKEN = 34;
const HOME = new THREE.Vector3(0, 5, -46);

type Shot = { p: number; at: [number, number, number]; look: [number, number, number]; fov: number };
const WIDE: Shot[] = [
  { p: 0.0, at: [-1.9, 1.72, 4.9], look: [0.35, 1.42, -5], fov: 40 },
  { p: 0.2, at: [-1.95, 1.7, 1.6], look: [0.1, 1.55, -9], fov: 42 },
  { p: 0.36, at: [-3.3, 1.95, -6.2], look: [-3.5, 1.7, -14], fov: 50 },
  { p: 0.52, at: [-7, 13, -15], look: [-9, 1.5, -58], fov: 48 },
  { p: 0.64, at: [10, 12.5, -52], look: [0, 1, -34], fov: 46 },
  { p: 0.76, at: [0.07, 5.16, -46.44], look: [0.088, 5.083, -46], fov: 32 },
  { p: 0.86, at: [0.07, 5.16, -46.44], look: [0.088, 5.083, -46], fov: 32 },
  { p: 1.0, at: [0.3, 5.62, -47.05], look: [0.55, 3.7, -36], fov: 44 },
];
/** A phone is tall, so the subject sits in the upper half and the text below it. */
const TALL: Shot[] = [
  { p: 0.0, at: [0.4, 2.35, 7.4], look: [1.7, 0.75, -4], fov: 58 },
  { p: 0.2, at: [0.2, 2.1, 4.2], look: [2.1, 0.7, -9], fov: 56 },
  { p: 0.36, at: [-3.4, 1.95, -6.2], look: [-3.5, 1.2, -14], fov: 60 },
  { p: 0.52, at: [-6, 14, -12], look: [-7, -1, -52], fov: 58 },
  { p: 0.64, at: [7, 13, -52], look: [0, -3, -34], fov: 56 },
  { p: 0.76, at: [0.01, 5.19, -46.52], look: [-0.015, 5.0, -46], fov: 40 },
  { p: 0.86, at: [0.01, 5.19, -46.52], look: [-0.015, 5.0, -46], fov: 40 },
  { p: 1.0, at: [0.35, 6.6, -48.6], look: [0.35, 1.6, -34], fov: 58 },
];

const ease = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
const clamp = THREE.MathUtils.clamp;
const between = (p: number, from: number, to: number): number => clamp((p - from) / (to - from), 0, 1);

export interface Scene {
  resize(width: number, height: number): void;
  /** `speed` is how fast the visitor scrolls, from -1 to 1. */
  render(progress: number, pointer: { x: number; y: number }, speed?: number): void;
  /** Draws fewer pixels. Returns false when it is already as low as it should go. */
  soften(): boolean;
  info(): { calls: number; triangles: number };
  dispose(): void;
}

export async function createScene(canvas: HTMLCanvasElement, light: boolean): Promise<Scene> {
  await document.fonts.load("800 100px 'Anek Latin Variable'", '0123456789').catch(() => {});
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !light, powerPreference: 'high-performance' });
  let sharpness = Math.min(devicePixelRatio, light ? 1.5 : 1.75);
  renderer.setPixelRatio(sharpness);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;

  const scene = new THREE.Scene();
  scene.add(sky());
  scene.fog = new THREE.FogExp2(HAZE, 0.0085);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const environment = pmrem.fromScene(new RoomEnvironment(), 0.05).texture;
  pmrem.dispose();
  scene.environment = environment;
  scene.environmentIntensity = 0.26;
  const camera = new THREE.PerspectiveCamera(46, 1, 0.05, 400);

  const random = seeded(11);
  const room = buildRoom(scene, light);
  const people = buildPeople(scene, room.seats, random);
  const city = buildCity(scene, random, light);
  const home = buildHome(scene);
  const flights = buildFlights(scene, people.leaving, random);

  let shots = WIDE;
  let shownNumber = -1;
  let shownGone = -1;
  let shownScreen = '';
  const at = new THREE.Vector3(), look = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3();

  return {
    resize(width, height) {
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      shots = camera.aspect < 0.85 ? TALL : WIDE;
      camera.updateProjectionMatrix();
    },
    render(p, pointer, speed = 0) {
      let i = 0;
      while (i < shots.length - 2 && p > shots[i + 1]!.p) i++;
      const from = shots[i]!, to = shots[i + 1]!;
      const t = ease(between(p, from.p, to.p));
      at.copy(a.fromArray(from.at).lerp(b.fromArray(to.at), t));
      look.copy(a.fromArray(from.look).lerp(b.fromArray(to.look), t));
      // Close to the phone the same hand movement must move the camera far less.
      const reach = clamp(at.distanceTo(look) / 10, 0.02, 1) * 0.35;
      camera.position.set(at.x + pointer.x * reach, at.y - pointer.y * reach * 0.6, at.z);
      // A hard scroll widens the view and leans into the turn, less so when something is close.
      const rush = speed * (reach / 0.35);
      camera.fov = THREE.MathUtils.lerp(from.fov, to.fov, t) + Math.abs(rush) * 9;
      camera.lookAt(look);
      camera.rotateZ(rush * 0.035);
      camera.updateProjectionMatrix();

      const inRoom = p < 0.5 || p > 0.6;
      room.group.visible = inRoom;
      const number = numberAt(p);
      if (number !== shownNumber) { room.setNumber(number); shownNumber = number; }
      const leaving = between(p, 0.05, 0.36);
      if (leaving !== shownGone) {
        people.setGone(leaving);
        renderer.shadowMap.needsUpdate = p < 0.45;
        shownGone = leaving;
      }
      flights.set(p);
      city.set(between(p, 0.28, 0.56), between(p, 0.86, 1));
      const screen = p > 0.66 ? `${p > 0.84}${number}` : shownScreen;
      if (screen !== shownScreen) { home.setScreen(p > 0.84, number); shownScreen = screen; }
      renderer.render(scene, camera);
    },
    soften() {
      if (sharpness <= 0.75) return false;
      sharpness = Math.max(0.75, sharpness * 0.78);
      renderer.setPixelRatio(sharpness);
      return true;
    },
    info: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }),
    dispose() {
      scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh || o instanceof THREE.Sprite)) return;
        o.geometry.dispose();
        for (const m of [o.material].flat() as (THREE.Material & { map?: THREE.Texture })[]) { m.map?.dispose(); m.dispose(); }
      });
      environment.dispose();
      renderer.dispose();
    },
  };
}

// The waiting room: 13 x 18 metres, first floor, with a wide window towards the city.

const ROOM = { left: -6, right: 7, front: -9, back: 9, height: 3.2 };
const OPENING = { left: -5.2, right: -1.6, bottom: 0.7, top: 2.8 };

function buildRoom(scene: THREE.Scene, light: boolean) {
  const group = new THREE.Group();
  scene.add(group);
  const wall = new THREE.MeshStandardMaterial({ color: 0x4a5552, roughness: 0.94, map: plaster() });
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, material: THREE.Material) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0), material);
    mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  const { left, right, front, back, height } = ROOM;
  // Front wall in four pieces around the window.
  box(left, OPENING.left, 0, height, front - 0.25, front, wall);
  box(OPENING.right, right, 0, height, front - 0.25, front, wall);
  box(OPENING.left, OPENING.right, 0, OPENING.bottom, front - 0.25, front, wall);
  box(OPENING.left, OPENING.right, OPENING.top, height, front - 0.25, front, wall);
  box(left - 0.2, left, 0, height, front, back, wall);
  box(right, right + 0.2, 0, height, front, back, wall);
  box(left, right, height, height + 0.2, front - 0.25, back, new THREE.MeshStandardMaterial({ color: 0x141918, roughness: 1 }));
  // Tiled floor, polished by years of feet.
  const tiles = new THREE.MeshStandardMaterial({ color: 0x56605c, roughness: 0.34, metalness: 0.05, map: tileTexture(), envMapIntensity: 1.4 });
  box(left, right, -0.2, 0, front - 0.25, back, tiles);
  // The painted band every clinic wall has.
  const band = new THREE.MeshStandardMaterial({ color: 0x16201d, roughness: 0.55 });
  box(OPENING.right, right - 0.001, 0, 1.15, front - 0.001, front + 0.012, band);
  box(right - 0.012, right, 0, 1.15, front, back, band);
  const frame = new THREE.MeshStandardMaterial({ color: 0x8b9490, roughness: 0.35, metalness: 0.9 });
  const f = 0.06;
  box(OPENING.left - f, OPENING.right + f, OPENING.bottom - f, OPENING.bottom, front - 0.3, front + 0.05, frame);
  box(OPENING.left - f, OPENING.right + f, OPENING.top, OPENING.top + f, front - 0.3, front + 0.05, frame);
  box(OPENING.left - f, OPENING.left, OPENING.bottom, OPENING.top, front - 0.3, front + 0.05, frame);
  box(OPENING.right, OPENING.right + f, OPENING.bottom, OPENING.top, front - 0.3, front + 0.05, frame);
  // The doctor's door, slightly open, with light behind it.
  const door = box(4.5, 5.6, 0, 2.2, front, front + 0.05, new THREE.MeshStandardMaterial({ color: 0x3b2c22, roughness: 0.6 }));
  door.castShadow = false;
  const gap = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 2.16), new THREE.MeshBasicMaterial({ color: WARM }));
  gap.position.set(4.47, 1.08, front + 0.03);
  group.add(gap);

  // Two tube lights. The front one is the key light of the whole room.
  const tube = new THREE.MeshBasicMaterial({ color: 0xf3fff9 });
  for (const [x, z] of [[2.4, -4.2], [2.4, 2.2]] as const) {
    const lamp = new THREE.Mesh(new THREE.CapsuleGeometry(0.02, 1.25, 4, 8), tube);
    lamp.rotation.z = Math.PI / 2;
    lamp.position.set(x, height - 0.09, z);
    group.add(lamp, glow(0xdffcf0, 1.5, 0.16, x, height - 0.1, z));
  }
  const key = new THREE.SpotLight(0xe6fff5, 190, 16, 1.02, 0.75, 1.7);
  key.position.set(2.6, height - 0.12, -4.0);
  key.target.position.set(1.9, 0, -1.4);
  key.castShadow = true;
  key.shadow.mapSize.setScalar(light ? 1024 : 2048);
  key.shadow.camera.near = 0.3;
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.02;
  key.shadow.radius = 5;
  const back2 = new THREE.PointLight(0xcfeee2, 17, 12, 1.7);
  back2.position.set(3.4, height - 0.3, 3.4);
  const night = new THREE.SpotLight(0x7fa6c8, 26, 14, 0.8, 1, 1.5);
  night.position.set(-3.6, 2.6, -11.5);
  night.target.position.set(-1.5, 0, 0);
  group.add(key, key.target, back2, night, night.target);

  // The number display.
  const face = document.createElement('canvas');
  face.width = 640; face.height = 384;
  const pen = face.getContext('2d')!;
  const texture = new THREE.CanvasTexture(face);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  const housing = new THREE.Mesh(new RoundedBoxGeometry(2.9, 1.79, 0.16, 3, 0.04), new THREE.MeshStandardMaterial({ color: 0x0c0f0e, roughness: 0.4, metalness: 0.5 }));
  housing.position.set(1.2, 2.1, front + 0.09);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(2.74, 1.644), new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }));
  screen.position.set(1.2, 2.1, front + 0.175);
  const spill = new THREE.PointLight(MINT, 20, 9, 1.7);
  spill.position.set(1.2, 1.9, front + 0.9);
  group.add(housing, screen, spill, glow(MINT, 4.4, 0.2, 1.2, 2.1, front + 0.3));

  // Rows of three-seat steel benches, all facing the display.
  const seats: THREE.Vector3[] = [];
  const pan: THREE.Matrix4[] = [], rest: THREE.Matrix4[] = [], beam: THREE.Matrix4[] = [], leg: THREE.Matrix4[] = [];
  const place = (list: THREE.Matrix4[], x: number, y: number, z: number, tilt = 0) =>
    list.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt, 0, 0)), new THREE.Vector3(1, 1, 1)));
  for (const z of [-5.6, -3.9, -2.2, -0.5, 1.2, 2.9]) {
    for (const x0 of [-0.7, 1.55, 3.8]) {
      for (let s = 0; s < 3; s++) {
        const x = x0 + s * 0.6;
        seats.push(new THREE.Vector3(x, 0.45, z));
        place(pan, x, 0.44, z, -0.05);
        place(rest, x, 0.76, z + 0.25, 0.2);
      }
      place(beam, x0 + 0.6, 0.36, z + 0.04);
      place(leg, x0 + 0.05, 0.18, z + 0.04);
      place(leg, x0 + 1.15, 0.18, z + 0.04);
    }
  }
  const steel = new THREE.MeshStandardMaterial({ color: 0xaab4b0, metalness: 0.9, roughness: 0.42, envMapIntensity: 2.4 });
  const parts: [THREE.BufferGeometry, THREE.Matrix4[]][] = [
    [new RoundedBoxGeometry(0.54, 0.03, 0.46, 2, 0.014), pan], [new RoundedBoxGeometry(0.54, 0.42, 0.025, 2, 0.012), rest],
    [new THREE.BoxGeometry(1.8, 0.07, 0.07), beam], [new RoundedBoxGeometry(0.06, 0.36, 0.5, 2, 0.015), leg],
  ];
  for (const [geometry, matrices] of parts) group.add(instances(geometry, steel, matrices, true));

  // Outside of the building, seen at the end of the film.
  const facade = new THREE.MeshStandardMaterial({ color: 0x1b2220, roughness: 0.95 });
  const shell = new THREE.Group();
  for (const [y0, y1] of [[GROUND, 0], [height + 0.2, height + 3.6]] as const) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(right - left + 0.4, y1 - y0, back - front), facade);
    mesh.position.set((left + right) / 2, (y0 + y1) / 2 - (y1 === 0 ? 0.21 : 0), (front + back) / 2);
    shell.add(mesh);
  }
  const cross = new THREE.MeshBasicMaterial({ color: MINT, toneMapped: false });
  for (const [w, h] of [[2.1, 0.7], [0.7, 2.1]] as const) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.12), cross);
    bar.position.set(2.6, 5.1, front - 0.4);
    shell.add(bar);
  }
  shell.add(glow(MINT, 9, 0.5, 2.6, 5.1, front - 0.8));
  scene.add(shell);

  return {
    group, seats,
    setNumber(value: number) {
      pen.fillStyle = '#050807';
      pen.fillRect(0, 0, 640, 384);
      pen.fillStyle = '#38f2a5';
      pen.font = "800 400px 'Anek Latin Variable', Arial Narrow, sans-serif";
      pen.textAlign = 'center';
      pen.textBaseline = 'alphabetic';
      pen.fillText(String(value), 320, 326);
      // Cut the digits into lamps, like the cheap LED boards they are.
      pen.fillStyle = 'rgba(5, 8, 7, .78)';
      for (let x = 0; x < 640; x += 11) pen.fillRect(x, 0, 2.5, 384);
      for (let y = 0; y < 384; y += 11) pen.fillRect(0, y, 640, 2.5);
      texture.needsUpdate = true;
    },
  };
}

// The people, seen from behind.

function buildPeople(scene: THREE.Scene, seats: THREE.Vector3[], random: () => number) {
  const torso = new THREE.LatheGeometry([[0.02, 0], [0.19, 0], [0.2, 0.12], [0.185, 0.26], [0.205, 0.4], [0.2, 0.47], [0.15, 0.535], [0.075, 0.57], [0.058, 0.6], [0.056, 0.66], [0, 0.66]].map(([x, y]) => new THREE.Vector2(x, y)), 28);
  torso.scale(1.08, 1, 0.66);
  const arm = (side: number) => new THREE.CapsuleGeometry(0.056, 0.27, 6, 14).rotateZ(side * 0.16).translate(side * 0.225, 0.3, -0.015);
  const thigh = (side: number) => new THREE.CapsuleGeometry(0.082, 0.34, 6, 14).rotateX(Math.PI / 2).translate(side * 0.1, 0.06, -0.22);
  const shin = (side: number) => new THREE.CapsuleGeometry(0.056, 0.32, 6, 12).translate(side * 0.1, -0.2, -0.42);
  const body = mergeGeometries([torso, arm(1), arm(-1), thigh(1), thigh(-1), shin(1), shin(-1)].map((g) => g.toNonIndexed()))!;
  const skin = mergeGeometries([
    new THREE.SphereGeometry(0.1, 26, 20).scale(0.88, 1.14, 0.98).translate(0, 0.755, -0.03),
    new THREE.SphereGeometry(0.026, 10, 8).scale(0.45, 1.15, 0.8).translate(0.09, 0.745, -0.025),
    new THREE.SphereGeometry(0.026, 10, 8).scale(0.45, 1.15, 0.8).translate(-0.09, 0.745, -0.025),
    new THREE.CylinderGeometry(0.05, 0.06, 0.14, 16).translate(0, 0.63, -0.005),
  ])!;
  const hair = new THREE.SphereGeometry(0.108, 26, 18, 0, Math.PI * 2, 0, 1.95).scale(0.92, 1.12, 1.02).rotateX(0.42).translate(0, 0.772, -0.012);
  const bun = mergeGeometries([
    new THREE.SphereGeometry(0.05, 16, 12).translate(0, 0.755, 0.115),
    new THREE.SphereGeometry(0.1, 20, 14).scale(0.98, 1.12, 0.85).translate(0, 0.745, 0.018),
  ])!;

  const chosen = seats.map((seat, i) => ({ seat, order: random(), empty: i % 13 === 5 })).filter((s) => !s.empty);
  const layer = (geometry: THREE.BufferGeometry, roughness: number, colours: number[], bias = 1) => {
    const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshStandardMaterial({ roughness }), chosen.length);
    for (let i = 0; i < chosen.length; i++) mesh.setColorAt(i, new THREE.Color(colours[Math.floor(random() ** bias * colours.length)]));
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    scene.add(mesh);
    return mesh;
  };
  const layers = [
    layer(body, 0.88, [0x51605c, 0x857b6c, 0x3a4b56, 0x9b998f, 0x2c3533, 0x6b5148, 0xb3afa3, 0x44564d]),
    layer(skin, 0.62, [0x6e4630, 0x8a5c40, 0x5a3826, 0x9c6e50]),
    layer(hair, 0.5, [0x0e0c0b, 0x15100e, 0x0b0b0d, 0x6a6762], 1.7),
  ];
  const buns = layer(bun, 0.5, [0x0e0c0b, 0x15100e]);
  const poses = chosen.map(({ seat, order }) => ({
    seat, order, size: 0.93 + random() * 0.14, turn: (random() - 0.5) * 0.45, lean: (random() - 0.35) * 0.16, side: (random() - 0.5) * 0.09, long: random() < 0.4,
  }));

  const matrix = new THREE.Matrix4(), position = new THREE.Vector3(), turn = new THREE.Quaternion(), scale = new THREE.Vector3();
  const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  return {
    leaving: poses.filter((x) => x.order < 0.92).map((x) => ({ from: x.seat.clone().setY(1), order: x.order })),
    setGone(progress: number) {
      poses.forEach((x, i) => {
        // A person takes a short part of the scroll to go. Four stay, because a clinic is never quite empty.
        const gone = x.order >= 0.92 ? 0 : ease(clamp((progress - x.order * 0.86) / 0.13, 0, 1));
        position.copy(x.seat);
        position.y += 0.02 + gone * 0.35;
        turn.setFromEuler(new THREE.Euler(x.lean, x.turn, x.side));
        scale.setScalar(Math.max(x.size * (1 - gone), 0.0001));
        matrix.compose(position, turn, scale);
        for (const mesh of layers) mesh.setMatrixAt(i, matrix);
        buns.setMatrixAt(i, x.long ? matrix : hidden);
      });
      for (const mesh of [...layers, buns]) mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

// Each person who leaves becomes a light that flies to a window.

function buildFlights(scene: THREE.Scene, leaving: { from: THREE.Vector3; order: number }[], random: () => number) {
  const window = new THREE.Vector3((OPENING.left + OPENING.right) / 2, 1.75, ROOM.front);
  const sprites = leaving.map(({ from, order }, i) => {
    const sprite = glow(WARM, 1, 1, 0, 0, 0);
    const side = i % 2 === 0 ? 1 : -1;
    const to = new THREE.Vector3(side * (7 + random() * 22) - 3, GROUND + 3 + random() * 7, -24 - random() * 46);
    const exit = window.clone().add(new THREE.Vector3((random() - 0.5) * 2.4, (random() - 0.5) * 1.2, 0));
    scene.add(sprite);
    return { sprite, order, curve: new THREE.CatmullRomCurve3([from, from.clone().lerp(exit, 0.5).setY(2 + random() * 0.6), exit, exit.clone().lerp(to, 0.4).add(new THREE.Vector3(0, 5, 0)), to], false, 'centripetal') };
  });
  return {
    set(p: number) {
      for (const { sprite, order, curve } of sprites) {
        const start = 0.05 + order * 0.86 * 0.31;
        const t = between(p, start + 0.02, start + 0.3);
        sprite.visible = t > 0 && t < 1;
        if (!sprite.visible) continue;
        curve.getPoint(ease(t), sprite.position);
        const size = 0.34 + 1.1 * t;
        sprite.scale.set(size, size, 1);
        sprite.material.opacity = Math.min(1, t * 9, (1 - t) * 7);
      }
    },
  };
}

// The city at night. One shader draws every window and switches them on.

function buildCity(scene: THREE.Scene, random: () => number, light: boolean) {
  const uniforms = { uLit: { value: 0 }, uFog: { value: new THREE.Color(HAZE) }, uWarm: { value: new THREE.Color(WARM) } };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec4 aBlock; // width, height, depth, seed
      varying vec3 vLocal; flat varying vec3 vNormal2; flat varying vec4 vBlock; varying float vDistance;
      void main() {
        vLocal = position * aBlock.xyz + vec3(0., aBlock.y * .5, 0.);
        vNormal2 = normal; vBlock = aBlock;
        vec4 view = modelViewMatrix * instanceMatrix * vec4(position, 1.);
        vDistance = -view.z;
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uLit; uniform vec3 uFog; uniform vec3 uWarm;
      varying vec3 vLocal; flat varying vec3 vNormal2; flat varying vec4 vBlock; varying float vDistance;
      float hash(vec3 p) { p = fract(p * .3183099 + vec3(.71, .113, .419)); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      void main() {
        float sideways = abs(vNormal2.x) > .5 ? vLocal.z : vLocal.x;
        float across = abs(vNormal2.x) > .5 ? vBlock.z : vBlock.x;
        vec3 colour = vec3(.013, .018, .019) + .03 * max(dot(vNormal2, normalize(vec3(-.3, .8, .5))), 0.);
        if (vNormal2.y < .5) {
          float columns = max(2., floor(across / 1.5));
          vec2 grid = vec2((sideways / across + .5) * columns, vLocal.y / 1.55);
          vec2 cell = floor(grid), inside = fract(grid);
          vec2 soft = fwidth(grid) * 1.2;
          vec2 edge = smoothstep(vec2(.26, .3) - soft, vec2(.26, .3) + soft, inside) * (1. - smoothstep(vec2(.74, .76) - soft, vec2(.74, .76) + soft, inside));
          float seed = hash(vec3(cell, vBlock.w + vNormal2.x * 3. + vNormal2.z * 7.));
          float on = smoothstep(seed, seed + .06, mix(.08, .6, uLit)) * step(.5, cell.y);
          float bright = .35 + .65 * hash(vec3(cell.yx, vBlock.w * 2.));
          vec3 lamp = mix(uWarm, vec3(.8, .93, 1.), step(.82, hash(vec3(cell * 3., vBlock.w))));
          // A curtain: brighter at the top of the window.
          colour += edge.x * edge.y * (vec3(.012, .016, .018) + on * bright * lamp * (.8 + .7 * inside.y));
          colour *= .92 + .08 * step(.06, fract(vLocal.y / 3.1));
        }
        float haze = 1. - exp(-pow(vDistance * .0105, 2.));
        gl_FragColor = vec4(mix(colour, uFog, haze), 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });

  const blocks: { x: number; z: number; w: number; h: number; d: number }[] = [];
  for (let z = -17; z > -128; z -= 8) {
    for (let x = -64; x <= 64; x += 8) {
      // The street from the balcony to the clinic, and the balcony's own view, stay open.
      if (Math.abs(x) < 7 && z > -84) continue;
      if (Math.abs(x) < 14 && z < -42 && z > -66) continue;
      if (random() < 0.12) continue;
      const near = Math.abs(x) < 16 && z > -46;
      blocks.push({ x: x + (random() - 0.5) * 2.2, z: z + (random() - 0.5) * 2, w: 4.6 + random() * 2.6, d: 4.6 + random() * 2.4, h: near ? 3.4 + random() * 3.4 : 3.8 + random() ** 3 * 13 });
    }
  }
  blocks.push({ x: 0, z: -50.2, w: 9, h: 7.9, d: 8 }); // the patient's own house
  // Streets behind and beside the clinic, for the last view.
  for (let z = -6; z <= 58; z += 8) for (let x = -64; x <= 64; x += 8) if (Math.abs(x) > 13 || z > 16) blocks.push({ x: x + random() * 2, z, w: 5 + random() * 2.4, d: 5 + random() * 2, h: 4 + random() ** 3 * 13 });
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  geometry.setAttribute('aBlock', new THREE.InstancedBufferAttribute(new Float32Array(blocks.flatMap((b) => [b.w, b.h, b.d, random() * 40])), 4));
  const buildings = instances(geometry, material, blocks.map((b) => new THREE.Matrix4().makeScale(b.w, b.h, b.d).setPosition(b.x, GROUND + b.h / 2, b.z)), false);
  scene.add(buildings);
  // Water tanks: no Indian roofline is right without them.
  const tanks = blocks.filter((_, i) => i % 2 === 0).map((b) => new THREE.Matrix4().setPosition(b.x + b.w * 0.2, GROUND + b.h + 0.6, b.z - b.d * 0.2));
  scene.add(instances(new THREE.CylinderGeometry(0.55, 0.6, 1.2, 14), new THREE.MeshStandardMaterial({ color: 0x0b0e0e, roughness: 0.7 }), tanks, false));

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), new THREE.MeshStandardMaterial({ color: 0x0c1010, roughness: 0.62, metalness: 0.1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, GROUND, -30);
  scene.add(ground);

  // Street lamps along the way.
  const posts: THREE.Matrix4[] = [];
  for (let z = -14; z > -80; z -= light ? 9 : 6.5) {
    for (const x of [-3.6, 3.6]) {
      posts.push(new THREE.Matrix4().setPosition(x, GROUND + 1.7, z));
      const pool = glow(WARM, 5, 0.32, x * 0.86, GROUND + 0.05, z);
      const flat = new THREE.Mesh(new THREE.PlaneGeometry(5.4, 5.4), new THREE.MeshBasicMaterial({ map: pool.material.map, color: WARM, transparent: true, opacity: 0.2, blending: THREE.AdditiveBlending, depthWrite: false }));
      flat.rotation.x = -Math.PI / 2;
      flat.position.set(x * 0.86, GROUND + 0.02, z);
      scene.add(flat, glow(WARM, 1.1, 0.95, x * 0.86, GROUND + 3.4, z));
    }
  }
  scene.add(instances(new THREE.CylinderGeometry(0.035, 0.05, 3.4, 8), new THREE.MeshStandardMaterial({ color: 0x1b2120, roughness: 0.6, metalness: 0.5 }), posts, false));

  // The patient's way to the clinic. Drawing more or fewer triangles makes it grow and shrink.
  const way = new THREE.CatmullRomCurve3([[1.1, GROUND + 0.08, -45], [0.9, GROUND + 0.08, -38], [-0.7, GROUND + 0.08, -29], [0.5, GROUND + 0.08, -20], [1.3, GROUND + 0.08, -12], [1.5, GROUND + 0.6, -9.6]].map((v) => new THREE.Vector3(...(v as [number, number, number]))));
  const route = new THREE.Mesh(new THREE.TubeGeometry(way, 220, 0.085, 6), new THREE.MeshBasicMaterial({ color: MINT, toneMapped: false }));
  const total = route.geometry.index!.count;
  const you = glow(MINT, 2.4, 1, 0, 0, 0);
  scene.add(route, you);

  return {
    set(lit: number, walked: number) {
      uniforms.uLit.value = lit;
      const part = ease(walked);
      route.geometry.setDrawRange(0, Math.floor((total * part) / 36) * 36);
      route.visible = you.visible = walked > 0.01;
      way.getPointAt(part, you.position);
    },
  };
}

// The balcony, with a phone leaning on a steel glass of tea.

function buildHome(scene: THREE.Scene) {
  const group = new THREE.Group();
  group.position.copy(HOME);
  scene.add(group);
  const ledge = new THREE.Mesh(new RoundedBoxGeometry(9, 0.14, 0.42, 3, 0.02), new THREE.MeshStandardMaterial({ color: 0x59615d, roughness: 0.86, map: plaster() }));
  ledge.position.set(0, -0.07, 0.04);
  const wall = new THREE.Mesh(new THREE.BoxGeometry(8.8, 0.95, 0.24), new THREE.MeshStandardMaterial({ color: 0x272e2b, roughness: 0.95 }));
  wall.position.set(0, -0.6, 0.04);
  ledge.receiveShadow = true;

  const phone = new THREE.Group();
  phone.position.set(0, 0.083, 0.01);
  // It faces the balcony and leans back a little.
  phone.rotation.set(0.2, Math.PI + 0.16, 0, 'YXZ');
  const shell = new THREE.Mesh(new RoundedBoxGeometry(0.078, 0.166, 0.0085, 5, 0.004), new THREE.MeshStandardMaterial({ color: 0x20262a, metalness: 0.85, roughness: 0.28, envMapIntensity: 4 }));
  const canvas = document.createElement('canvas');
  canvas.width = 720; canvas.height = 1560;
  const pen = canvas.getContext('2d')!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.0722, 0.1564), new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }));
  screen.position.z = 0.0044;
  phone.add(shell, screen);

  const steel = new THREE.MeshStandardMaterial({ color: 0xc9d1cd, metalness: 1, roughness: 0.2, envMapIntensity: 5 });
  const glass = new THREE.Mesh(new THREE.LatheGeometry([[0, 0.004], [0.026, 0.004], [0.0275, 0], [0.029, 0.004], [0.034, 0.1], [0.0365, 0.103], [0.0355, 0.105], [0.0325, 0.1], [0.0275, 0.009], [0, 0.009]].map(([x, y]) => new THREE.Vector2(x, y)), 48), steel);
  glass.position.set(-0.088, 0, 0.052);
  const tea = new THREE.Mesh(new THREE.CircleGeometry(0.0315, 32), new THREE.MeshStandardMaterial({ color: 0x6b3f22, roughness: 0.25 }));
  tea.rotation.x = -Math.PI / 2;
  tea.position.set(-0.088, 0.088, 0.052);

  const lamp = new THREE.SpotLight(0xffd9ae, 7, 5, 0.7, 0.9, 1.6);
  lamp.position.set(-1.1, 1.35, -1.1);
  lamp.target = phone;
  const bounce = new THREE.PointLight(MINT, 0.05, 1.2, 1.6);
  bounce.position.set(0, 0.1, -0.12);
  group.add(ledge, wall, phone, glass, tea, lamp, bounce);

  return {
    setScreen(go: boolean, number: number) {
      const ink = go ? '#04130c' : '#ecebe5';
      const soft = go ? '#0b4a31' : '#98a19d';
      const face = (weight: number, size: number) => `${weight} ${size}px 'Anek Latin Variable', Arial Narrow, sans-serif`;
      pen.fillStyle = go ? '#38f2a5' : '#0a0c0b';
      pen.fillRect(0, 0, 720, 1560);
      const write = (text: string, x: number, y: number, font: string, colour: string, stretch: CanvasFontStretch = 'normal') => {
        pen.font = font;
        pen.fontStretch = stretch;
        pen.fillStyle = colour;
        pen.fillText(text, x, y);
      };
      write('Your token', 56, 190, face(600, 50), ink);
      write(String(TOKEN), 56, 250, face(500, 46), soft);
      if (!go) write('Leave at', 56, 520, face(550, 84), ink);
      if (go) {
        write('Leave', 46, 640, face(800, 330), ink, 'condensed');
        write('now', 46, 880, face(800, 330), ink, 'condensed');
      } else write('6:40', 40, 815, face(800, 420), '#38f2a5', 'condensed');
      write('Your turn is likely', 56, go ? 1010 : 950, face(500, 52), ink);
      write('between 7:05 and 7:35.', 56, go ? 1078 : 1018, face(500, 52), ink);
      const count = Math.max(0, TOKEN - number);
      for (let i = 0; i <= count; i++) { pen.fillStyle = i === count ? ink : soft; const h = i === count ? 96 : 52; pen.fillRect(56 + i * 34, 1300 - h, 22, h); }
      write(`Now ${number}`, 56, 1392, face(600, 50), ink);
      texture.needsUpdate = true;
      bounce.intensity = go ? 0.22 : 0.05;
    },
  };
}

// Helpers

/** Darkest overhead, with the glow every city throws on its own horizon. */
function sky(): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(240, 24, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: { uHaze: { value: new THREE.Color(HAZE) } },
    vertexShader: 'varying vec3 vWay; void main() { vWay = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: `uniform vec3 uHaze; varying vec3 vWay;
      void main() {
        float up = clamp(normalize(vWay).y, 0., 1.);
        vec3 colour = mix(uHaze * 2.2 + vec3(.022, .012, .004), vec3(.0022, .0035, .0045), pow(up, .38));
        gl_FragColor = vec4(colour, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  mesh.renderOrder = -1;
  mesh.frustumCulled = false;
  return mesh;
}

let glowTexture: THREE.Texture | undefined;
function glow(color: number, size: number, opacity: number, x: number, y: number, z: number): THREE.Sprite {
  if (!glowTexture) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const pen = canvas.getContext('2d')!;
    const fade = pen.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [stop, alpha] of [[0, 1], [0.08, 0.75], [0.25, 0.22], [0.55, 0.05], [1, 0]] as const) fade.addColorStop(stop, `rgba(255,255,255,${alpha})`);
    pen.fillStyle = fade;
    pen.fillRect(0, 0, 128, 128);
    glowTexture = new THREE.CanvasTexture(canvas);
  }
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture, color, opacity, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  sprite.scale.set(size, size, 1);
  sprite.position.set(x, y, z);
  return sprite;
}

function instances(geometry: THREE.BufferGeometry, material: THREE.Material, matrices: THREE.Matrix4[], shadows: boolean): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
  matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.castShadow = mesh.receiveShadow = shadows;
  mesh.frustumCulled = false;
  return mesh;
}

function drawn(size: number, repeat: [number, number], draw: (pen: CanvasRenderingContext2D, random: () => number) => void): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  draw(canvas.getContext('2d')!, seeded(5));
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(...repeat);
  texture.anisotropy = 8;
  return texture;
}

const plaster = (): THREE.Texture => drawn(512, [2, 1], (pen, random) => {
  pen.fillStyle = '#dcdcdc';
  pen.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 2600; i++) {
    const v = Math.floor(150 + random() * 105);
    pen.fillStyle = `rgba(${v},${v},${v},.05)`;
    pen.beginPath();
    pen.arc(random() * 512, random() * 512, 4 + random() * 46, 0, 7);
    pen.fill();
  }
});

const tileTexture = (): THREE.Texture => drawn(512, [11, 15], (pen, random) => {
  pen.fillStyle = '#c9cfcc';
  pen.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 1500; i++) {
    const v = Math.floor(90 + random() * 150);
    pen.fillStyle = `rgba(${v},${v + 4},${v},.5)`;
    pen.beginPath();
    pen.ellipse(random() * 512, random() * 512, 1 + random() * 5, 1 + random() * 4, random() * 3, 0, 7);
    pen.fill();
  }
  pen.strokeStyle = '#59605d';
  pen.lineWidth = 6;
  pen.strokeRect(0, 0, 512, 512);
});

function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
    return a / 4294967296;
  };
}
