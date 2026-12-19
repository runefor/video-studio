// Procedural Hero3D scene presets, spatial camera tracks and lighting recipes.
// Everything here is data or a pure function of the scene-local frame. The page
// passes in its single hero3d module (and with it the one Three.js instance), so
// this file never imports Three.js. Node validation imports the same tables.

const num = (min, max, value) => ({type: "number", min, max, default: value});
const vec3 = value => ({type: "vec3", min: -100, max: 100, default: value});
const common = {target: vec3([0, 0, 0]), fov: num(10, 90, 30), ease: {type: "enum", values: ["smooth", "linear"], default: "smooth"}};

// World-space camera moves. Azimuth 0 places the camera on +Z looking at the target
// (the hero3d default view); heights are relative to the target. Distances are scene units.
export const cameraTracks = {
  orbit: {name: "3D orbit around a target", parameters: {...common, radius: num(0.5, 100, 9), height: num(-50, 50, 1),
    fromAzimuth: num(-720, 720, -30), toAzimuth: num(-720, 720, 30)}},
  dolly: {name: "3D dolly toward a target", parameters: {...common, azimuth: num(-360, 360, 0), height: num(-50, 50, 0.6),
    fromDistance: num(0.5, 100, 12), toDistance: num(0.5, 100, 7)}},
  crane: {name: "3D crane up or down", parameters: {...common, azimuth: num(-360, 360, 0), radius: num(0.5, 100, 9),
    fromHeight: num(-50, 50, -1), toHeight: num(-50, 50, 5)}},
  "rack-focus": {name: "Locked camera with a focus pull", parameters: {...common, azimuth: num(-360, 360, 0), radius: num(0.5, 100, 9),
    height: num(-50, 50, 0.6), fromFocus: num(0.1, 200, 5), toFocus: num(0.1, 200, 9),
    aperture: num(0.0001, 0.05, 0.01), maxBlur: num(0.001, 0.05, 0.015)}},
};

export function resolveCamera({track, ...values}) {
  const defaults = Object.entries(cameraTracks[track].parameters).map(([name, rule]) => [name, rule.default]);
  return {track, ...Object.fromEntries(defaults), ...values};
}

const radians = degrees => degrees * Math.PI / 180;
function around([x, y, z], distance, height, azimuth) {
  return [x + distance * Math.sin(radians(azimuth)), y + height, z + distance * Math.cos(radians(azimuth))];
}

// A resolved camera and progress in [0, 1] (clamped) -> {position, target, fov, focus?}.
export function trackPose(camera, progress) {
  const t = Math.min(1, Math.max(0, progress));
  const u = camera.ease === "linear" ? t : t * t * (3 - 2 * t);
  const mix = (from, to) => from + (to - from) * u;
  const {target, fov} = camera;
  switch (camera.track) {
    case "orbit": return {position: around(target, camera.radius, camera.height, mix(camera.fromAzimuth, camera.toAzimuth)), target, fov};
    case "dolly": return {position: around(target, mix(camera.fromDistance, camera.toDistance), camera.height, camera.azimuth), target, fov};
    case "crane": return {position: around(target, camera.radius, mix(camera.fromHeight, camera.toHeight), camera.azimuth), target, fov};
    case "rack-focus": return {position: around(target, camera.radius, camera.height, camera.azimuth), target, fov,
      focus: mix(camera.fromFocus, camera.toFocus)};
    default: throw new Error(`Unknown camera track: ${camera.track}`);
  }
}

// hero3d environment, light and tone recipes. Shadows come from the preset's floor.
export const lightingPresets = {
  studio: {envMap: "studio"},
  "low-key": {envMap: "studio", envIntensity: 0.7, exposure: 0.9, key: {position: [-6, 3, 3], intensity: 3, color: "#ffe2c4"},
    rim: {position: [5, 4, -6], intensity: 5, color: "#cfe4ff"}},
  daylight: {envMap: "room", envIntensity: 0.55, background: "#9eacb6", key: {position: [7, 9, 4], intensity: 3.2, color: "#fff0d6"},
    rim: {position: [-6, 4, -8], intensity: 0.8, color: "#cfe0ff"}},
};
export const materialPresets = ["chrome", "satin", "brandPlastic", "iridescent", "glass"];
// Optional model-layer fields. Lighting applies to GLB layers too; material and color to presets.
export const presetParameters = {lighting: {type: "enum", values: Object.keys(lightingPresets)},
  material: {type: "enum", values: materialPresets}, color: {type: "hex-rgb"}};

const pick = (random, list) => list[Math.floor(random() * list.length)];
const box = (THREE, material, [w, h, d], [x, y, z]) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  return mesh;
};

function gearGeometry(THREE, teeth, module, bore) {
  const pitch = teeth * module / 2, tip = pitch + module, root = pitch - 1.25 * module, step = 2 * Math.PI / teeth;
  const shape = new THREE.Shape();
  for (let i = 0; i < teeth; i++) {
    // Tooth i is centred on angle i * step, which the meshing phase below relies on.
    for (const [r, f] of [[root, -0.3], [tip, -0.13], [tip, 0.13], [root, 0.3]]) {
      const a = (i + f) * step;
      if (i === 0 && f === -0.3) shape.moveTo(r * Math.cos(a), r * Math.sin(a));
      else shape.lineTo(r * Math.cos(a), r * Math.sin(a));
    }
  }
  shape.closePath();
  shape.holes.push(new THREE.Path().absarc(0, 0, bore, 0, 2 * Math.PI, true));
  const spokes = (root - bore) / 2;
  if (spokes > 0.25) {
    for (let i = 0; i < 5; i++) {
      const a = (i + 0.5) * 2 * Math.PI / 5, r = bore + spokes;
      shape.holes.push(new THREE.Path().absarc(r * Math.cos(a), r * Math.sin(a), spokes * 0.62, 0, 2 * Math.PI, true));
    }
  }
  const geometry = new THREE.ExtrudeGeometry(shape, {depth: 0.2, curveSegments: 20,
    bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.02, bevelSegments: 2});
  return geometry.translate(0, 0, -0.1);
}

// Each preset: default camera/lighting/material, layout(random) -> plain data,
// build(THREE, layout, material, scene) -> {id: Object3D}, optional animate().
// Coordinates are metres with the floor (or rig centre) at the origin and +Y up.
export const scenePresets = {
  "mechanical-hero": {
    name: "Meshing gear train on a back plate",
    camera: {track: "orbit", radius: 11, height: 1.2, fromAzimuth: -38, toAzimuth: 32},
    lighting: "low-key", material: "chrome",
    layout(random) {
      const module = 0.09;
      const teeth = [pick(random, [28, 32, 36]), pick(random, [14, 16, 18]), pick(random, [20, 22, 24])];
      const directions = [-(12 + random() * 26), 48 + random() * 30].map(radians);
      const gears = [{teeth: teeth[0], center: [0, 0], ratio: 1, phase: 0}];
      for (let [i, theta] of directions.entries()) {
        const a = gears[i], n = teeth[i + 1], k = a.teeth / n, d = (a.teeth + n) * module / 2;
        const at = () => [a.center[0] + d * Math.cos(theta), a.center[1] + d * Math.sin(theta)];
        // Swing the third gear away from the first until their tips clear.
        while (i && Math.hypot(...at().map((value, axis) => value - gears[0].center[axis])) < (gears[0].teeth + n + 5) * module / 2) {
          theta -= radians(4);
        }
        // Rolling contact: when A has a tooth on the centre line, B has a gap facing it.
        gears.push({teeth: n, center: at(), ratio: -k * a.ratio, phase: -k * a.phase + theta * (1 + k) + Math.PI - Math.PI / n});
      }
      const mid = [0, 1].map(axis => (Math.min(...gears.map(g => g.center[axis])) + Math.max(...gears.map(g => g.center[axis]))) / 2);
      for (const gear of gears) gear.center = gear.center.map((value, axis) => value - mid[axis]);
      return {module, gears, speed: 0.5 + random() * 0.3};
    },
    build(THREE, {module, gears}, material, scene) {
      const hero = new THREE.Group();
      const plate = material("satin", "#202329"), brass = material("satin", "#b8925a"), steel = material("chrome");
      const face = material(scene.material, scene.color);
      hero.add(box(THREE, plate, [6.2, 4.4, 0.16], [0, 0, -0.42]));
      const parts = {hero};
      for (const [i, gear] of gears.entries()) {
        const pitch = gear.teeth * module / 2, bore = Math.max(0.12, pitch * 0.18);
        const mesh = new THREE.Mesh(gearGeometry(THREE, gear.teeth, module, bore), i === 1 ? brass : face);
        mesh.position.set(...gear.center, 0);
        const axle = new THREE.Mesh(new THREE.CylinderGeometry(bore * 0.92, bore * 0.92, 0.62, 32), steel);
        axle.rotation.x = Math.PI / 2;
        axle.position.set(...gear.center, -0.08);
        hero.add(mesh, axle);
        parts[`gear-${i + 1}`] = mesh;
      }
      return parts;
    },
    animate({gears, speed}, seconds) {
      const turn = speed * seconds;
      return {objects: Object.fromEntries(gears.map((gear, i) => [`gear-${i + 1}`, {rotation: [0, 0, gear.ratio * turn + gear.phase]}]))};
    },
  },
  "product-reveal": {
    name: "Turntable product reveal with a light sweep",
    camera: {track: "dolly", target: [0, 1.3, 0], height: 0.5, fromDistance: 13, toDistance: 8},
    lighting: "studio", material: "brandPlastic", color: "#d9622b",
    options: {ground: {y: 0, opacity: 0.5}},
    layout(random) {
      const props = Array.from({length: 3}, (_, i) => ({position: [-2.4 + i * 2.2 + random() * 0.6, 0, 2.2 + random() * 1.4],
        radius: 0.14 + random() * 0.1}));
      return {height: 2 + random() * 0.6, radius: 0.55 + random() * 0.15, props};
    },
    build(THREE, {height: h, radius: r, props}, material, scene) {
      const product = new THREE.Group();
      const profile = [[0, 0], [r * 0.92, 0], [r, 0.08], [r, h * 0.68], [r * 0.93, h * 0.76], [r * 0.72, h * 0.83],
        [r * 0.42, h * 0.88], [r * 0.38, h]].map(([x, y]) => new THREE.Vector2(x, y));
      product.add(new THREE.Mesh(new THREE.LatheGeometry(profile, 64), material(scene.material, scene.color)));
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.43, r * 0.43, 0.36, 48), material("chrome"));
      cap.position.y = h + 0.16;
      product.add(cap);
      product.position.y = 0.3;
      const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.55, 0.3, 64), material("satin", "#2b2e34"));
      pedestal.position.y = 0.15;
      const hero = new THREE.Group();
      hero.add(pedestal, product);
      const stones = new THREE.Group();
      const stone = material("satin", "#8d8a84");
      for (const prop of props) {
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(prop.radius, 24, 12), stone);
        mesh.scale.y = 0.62;
        mesh.position.set(prop.position[0], prop.radius * 0.62, prop.position[2]);
        stones.add(mesh);
      }
      return {hero, product, props: stones};
    },
    animate(layout, seconds, progress) {
      return {objects: {product: {rotation: [0, radians(-40 + 80 * progress), 0]}}, sweep: 0.05 + 0.9 * progress};
    },
  },
  "architecture": {
    name: "Open pavilion on a plinth",
    camera: {track: "crane", target: [0, 1.5, 0], azimuth: 28, radius: 17, fromHeight: 0.2, toHeight: 8, fov: 35},
    lighting: "daylight", material: "satin", color: "#d7d2c8",
    options: {ground: {y: -0.401, opacity: 0.45}},
    layout(random) {
      return {columns: pick(random, [4, 5, 6]), opening: -2 + random() * 4, overhang: 0.3 + random() * 0.5};
    },
    build(THREE, {columns, opening, overhang}, material, scene) {
      const hero = new THREE.Group();
      const concrete = material("satin", "#a7a29a"), wall = material("satin", "#7d7770"), column = material(scene.material, scene.color);
      hero.add(box(THREE, concrete, [12, 0.4, 8], [0, -0.2, 0]));
      for (let i = 0; i < 3; i++) hero.add(box(THREE, concrete, [4, 0.4 - (i + 1) * 0.1, 0.4], [0, -0.2 - (i + 1) * 0.05, 4.2 + i * 0.4]));
      for (let i = 0; i < columns; i++) {
        for (const z of [-2.6, 2.6]) hero.add(box(THREE, column, [0.3, 3, 0.3], [-4.5 + 9 * i / (columns - 1), 1.5, z]));
      }
      hero.add(box(THREE, concrete, [10 + 2 * overhang, 0.3, 6.2 + 2 * overhang], [0, 3.15, 0]));
      const left = opening - 1.1, right = opening + 1.1;
      hero.add(box(THREE, wall, [left + 5.5, 3, 0.2], [(left - 5.5) / 2, 1.5, -3.4]));
      hero.add(box(THREE, wall, [5.5 - right, 3, 0.2], [(right + 5.5) / 2, 1.5, -3.4]));
      return {hero};
    },
  },
};

// A layer validated by scene-schema.mjs -> the JSON the browser adapter receives.
export function resolveModelLayer(layer) {
  const preset = scenePresets[layer.preset];
  const camera = layer.camera ?? preset?.camera;
  return {
    ...(layer.preset ? {preset: layer.preset, material: layer.material ?? preset.material, color: layer.color ?? preset.color}
      : {transform: layer.transform ?? "fit"}),
    rotationY: layer.rotationY ?? [0, 0],
    ...(camera && {camera: resolveCamera(camera)}),
    ...((layer.lighting ?? preset?.lighting) && {lighting: layer.lighting ?? preset.lighting}),
  };
}

// hero3d = the page's hero3d module. Returns createHero3D options and state(frame).
export function heroScene({THREE, rng, makeMaterial}, scene, seed, data) {
  const preset = scenePresets[scene.preset];
  const layout = preset?.layout(rng(seed));
  const options = {...lightingPresets[scene.lighting], ...preset?.options};
  if (scene.transparent) delete options.background;
  if (scene.camera?.track === "rack-focus") {
    options.dof = {aperture: scene.camera.aperture, maxblur: scene.camera.maxBlur, focus: scene.camera.fromFocus};
  }
  if (preset) {
    options.objects = [];
    options.build = () => preset.build(THREE, layout, (name, color) => makeMaterial(name, color), scene);
  } else {
    // Import transform policy: "fit" scales the longest side to 2 units and recentres
    // one hero object; "physical" keeps glTF metres, origin and +Y-up orientation.
    options.objects = [{id: "hero", kind: "gltf", data, fit: scene.transform === "physical" ? false : 2}];
  }
  function state({index, time}) {
    const progress = scene.frames > 1 ? index / (scene.frames - 1) : 0;
    const [from, to] = scene.rotationY;
    const result = {objects: {hero: {rotation: [0, radians(from + (to - from) * progress), 0]}}};
    if (scene.camera) {
      const {focus, ...camera} = trackPose(scene.camera, progress);
      result.camera = camera;
      if (focus !== undefined) result.focus = focus;
    }
    if (preset?.animate) {
      const {objects, ...rest} = preset.animate(layout, time, progress);
      Object.assign(result.objects, objects);
      Object.assign(result, rest);
    }
    return result;
  }
  return {options, state};
}
