// 3D asset studio. Landed by Locus at vendor/studio3d.js with Three.js beside it.
//
//   import { createAssetStudio, photoHullMesh, THREE } from "./vendor/studio3d.js";
//   import { reconstructFromPhoto } from "./vendor/reconstruct.js";
//
//   const studio = createAssetStudio();
//   studio.setModel(photoHullMesh(await reconstructFromPhoto()));
//   studio.rig({ head: neck, arms: [leftArm, rightArm], legs: [leftLeg, rightLeg], twist: spine });
//   studio.addClip("idle", (t) => { body.position.y = 0.02 * Math.sin(t * Math.PI * 2); });
//
// It owns the renderer, camera, lights, orbit, zoom, clips and every exporter, and it installs
// window.__locusAsset, which the Locus toolbar talks to. Build the subject; leave the rest here.
import * as THREE from "./three.module.js";
import { OrbitControls } from "./jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "./jsm/environments/RoomEnvironment.js";
import { GLTFExporter } from "./jsm/exporters/GLTFExporter.js";
import { STLExporter } from "./jsm/exporters/STLExporter.js";
import { GLTFLoader } from "./jsm/loaders/GLTFLoader.js";
import { BUILD } from "./asset-build.js";

export { THREE, GLTFLoader, OrbitControls, BUILD };

const ONE_SHOT = /^(jump|pickup|attack)/;
const TEXTURE_SLOTS = [
  "map",
  "normalMap",
  "roughnessMap",
  "metalnessMap",
  "aoMap",
  "emissiveMap",
  "alphaMap",
];

/** Mesh from reconstruct.js, textured with the subject's own photo. */
export function photoHullMesh(hull, opts = {}) {
  const geometry = new THREE.BufferGeometry();
  const flat = (pick) => new THREE.Float32BufferAttribute(hull.verts.flatMap(pick), 0);
  geometry.setAttribute(
    "position",
    Object.assign(
      flat((v) => [v.x, v.y, v.z]),
      { itemSize: 3 },
    ),
  );
  geometry.setAttribute(
    "normal",
    Object.assign(
      flat((v) => [v.nx, v.ny, v.nz]),
      { itemSize: 3 },
    ),
  );
  geometry.setAttribute(
    "uv",
    Object.assign(
      flat((v) => [v.u, 1 - v.v]),
      { itemSize: 2 },
    ),
  );
  for (const name of ["position", "normal", "uv"]) {
    const attribute = geometry.getAttribute(name);
    attribute.count = attribute.array.length / attribute.itemSize;
  }
  geometry.setIndex(hull.faces.flat());
  const material = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0 });
  if ((opts.texture ?? BUILD.texture) && hull.albedo) {
    const map = new THREE.CanvasTexture(hull.albedo);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    map.name = "albedo";
    material.map = map;
  } else {
    material.color.set(opts.color || "#b9b2a6");
  }
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = opts.name || "Subject";
  mesh.userData.part = "body";
  return mesh;
}

function eachMesh(root, fn) {
  root?.traverse((node) => {
    if (node.isMesh) fn(node);
  });
}
function materialsOf(mesh) {
  return Array.isArray(mesh.material) ? mesh.material : [mesh.material];
}

/** Uncompressed zip, so texture sets download as one file without another library. */
function zip(files) {
  const table = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (bytes) => {
    let c = 0xffffffff;
    for (const b of bytes) c = table[(c ^ b) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const { name, bytes } of files) {
    const label = new TextEncoder().encode(name);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(4, 20, true);
    head.setUint16(12, 0x21, true); // 1 January 1980
    head.setUint32(14, crc32(bytes), true);
    head.setUint32(18, bytes.length, true);
    head.setUint32(22, bytes.length, true);
    head.setUint16(26, label.length, true);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    new Uint8Array(entry.buffer).set(new Uint8Array(head.buffer, 4, 26), 6);
    entry.setUint32(42, offset, true);
    parts.push(head.buffer, label, bytes);
    directory.push(entry.buffer, label);
    offset += 30 + label.length + bytes.length;
  }
  const size = directory.reduce((sum, part) => sum + part.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end.buffer], { type: "application/zip" });
}

/**
 * Turn a pose function into a real AnimationClip by sampling it, so it plays here and exports
 * inside the GLB. `pose(t)` gets 0..1 and moves the objects of the model.
 */
function bakeClip(name, pose, model, { duration = 1.2, fps = 24 }) {
  const frames = Math.max(2, Math.round(duration * fps));
  const nodes = [];
  model.traverse((node) => {
    nodes.push({
      node,
      rest: [node.position.toArray(), node.quaternion.toArray(), node.scale.toArray()],
      samples: [[], [], []],
    });
  });
  const reset = () => {
    for (const { node, rest } of nodes) {
      node.position.fromArray(rest[0]);
      node.quaternion.fromArray(rest[1]);
      node.scale.fromArray(rest[2]);
    }
  };
  const times = [];
  for (let frame = 0; frame <= frames; frame++) {
    reset();
    pose(frame / frames, model);
    times.push((frame / frames) * duration);
    for (const { node, samples } of nodes) {
      samples[0].push(...node.position.toArray());
      samples[1].push(...node.quaternion.toArray());
      samples[2].push(...node.scale.toArray());
    }
  }
  reset();
  const tracks = [];
  const kinds = [
    ["position", THREE.VectorKeyframeTrack],
    ["quaternion", THREE.QuaternionKeyframeTrack],
    ["scale", THREE.VectorKeyframeTrack],
  ];
  for (const { node, rest, samples } of nodes) {
    kinds.forEach(([property, Track], i) => {
      const width = rest[i].length;
      const moves = samples[i].some((v, k) => Math.abs(v - rest[i][k % width]) > 1e-6);
      if (moves) tracks.push(new Track(`${node.uuid}.${property}`, times, samples[i]));
    });
  }
  return new THREE.AnimationClip(name, duration, tracks);
}

export function createAssetStudio(opts = {}) {
  let canvas = opts.canvas || document.querySelector("canvas");
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.id = "stage";
    document.body.prepend(canvas);
  }
  document.documentElement.setAttribute("data-locus-studio3d", "");
  const style = document.createElement("style");
  // The host fakes a grid, clay and lights with CSS for studios that have none. This one has.
  style.textContent =
    "html,body{margin:0;height:100%;overflow:hidden}" +
    "html[data-locus-studio3d] canvas{display:block;filter:none!important;touch-action:none}" +
    "html[data-locus-studio3d] body{filter:none!important}" +
    "html[data-locus-studio3d].locus-grid body::after{display:none!important}";
  document.head.append(style);
  if (!opts.canvas) Object.assign(canvas.style, { width: "100vw", height: "100vh" });

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  scene.environmentIntensity = 0.45;
  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.enableZoom = false; // The host owns the wheel and calls zoom().

  const key = new THREE.DirectionalLight("#ffffff", 1.3);
  const fill = new THREE.DirectionalLight("#dfe8ff", 0.25);
  const rim = new THREE.DirectionalLight("#cfe0ff", 0);
  const lights = new THREE.Group();
  lights.add(key, fill, rim, key.target, fill.target, rim.target);
  scene.add(lights);
  let grid = null;

  const slot = new THREE.Group();
  scene.add(slot);
  let model = null;
  let mixer = null;
  let current = null;
  const clips = new Map();
  let joints = {};
  let jointRest = new Map();
  let onPose = null;
  const originals = new Map();
  const view = { material: "studio", wire: false, part: "all", units: "m", grid: false };
  let speed = 1;
  let center = new THREE.Vector3();
  let radius = 1;

  const clay = new THREE.MeshStandardMaterial({ color: "#b8b0a4", roughness: 0.9 });
  const flatMaterials = new Map();
  function flatMaterial(source) {
    let flat = flatMaterials.get(source);
    if (!flat) {
      flat = new THREE.MeshBasicMaterial({
        map: source.map || null,
        color: source.color?.clone() || new THREE.Color("#ffffff"),
        vertexColors: source.vertexColors,
        side: source.side,
        transparent: source.transparent,
        opacity: source.opacity,
      });
      flatMaterials.set(source, flat);
    }
    return flat;
  }

  function dressModel() {
    const parts = new Set();
    eachMesh(model, (mesh) => parts.add(mesh.userData.part || "body"));
    eachMesh(model, (mesh) => {
      if (!originals.has(mesh)) originals.set(mesh, mesh.material);
      const own = originals.get(mesh);
      const swap = (source) =>
        view.material === "clay"
          ? clay
          : view.material === "albedo"
            ? flatMaterial(source)
            : source;
      mesh.material = Array.isArray(own) ? own.map(swap) : swap(own);
      for (const material of materialsOf(mesh)) material.wireframe = view.wire;
      const part = mesh.userData.part || "body";
      mesh.visible = view.part === "all" || !parts.has(view.part) || part === view.part;
    });
  }

  /** Run fn on the plain model: rest pose, own materials, every part visible. */
  async function withPlainModel(fn) {
    if (!model) throw new Error("There is no model to export yet.");
    const time = current?.time ?? 0;
    mixer?.stopAllAction();
    const saved = { ...view };
    const pose = new Map();
    for (const [node, rest] of jointRest) {
      pose.set(node, node.quaternion.clone());
      node.quaternion.copy(rest);
    }
    Object.assign(view, { material: "studio", wire: false, part: "all" });
    dressModel();
    model.updateMatrixWorld(true);
    try {
      return await fn(model);
    } finally {
      Object.assign(view, saved);
      dressModel();
      for (const [node, value] of pose) node.quaternion.copy(value);
      if (current) {
        current.play();
        current.time = time;
      }
    }
  }

  function frame(direction) {
    const half = Math.min(camera.fov, camera.fov * camera.aspect) * 0.5 * THREE.MathUtils.DEG2RAD;
    const distance = (radius / Math.sin(half)) * 1.08;
    camera.near = distance / 100;
    camera.far = distance * 20;
    camera.position.copy(center).addScaledVector(direction.normalize(), distance);
    camera.updateProjectionMatrix();
    controls.target.copy(center);
    controls.update();
  }

  function measure() {
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model, true);
    if (box.isEmpty()) box.set(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1, 0.5));
    box.getCenter(center);
    radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-4);
    lights.position.copy(center);
    key.position.set(1.2, 1.8, 2.2).multiplyScalar(radius);
    fill.position.set(-2, 0.4, 1).multiplyScalar(radius);
    rim.position.set(-1, 1.4, -2.4).multiplyScalar(radius);
    if (grid) scene.remove(grid);
    const size = 10 ** Math.ceil(Math.log10(radius * 4));
    grid = new THREE.GridHelper(size, 20, "#8a8f98", "#5b6068");
    grid.position.set(center.x, box.min.y, center.z);
    grid.visible = view.grid;
    scene.add(grid);
  }

  function setModel(object, extra = {}) {
    if (model) slot.remove(model);
    originals.clear();
    clips.clear();
    jointRest = new Map();
    joints = {};
    current = null;
    model = object;
    slot.add(object);
    mixer = new THREE.AnimationMixer(object);
    for (const clip of extra.clips || []) clips.set(clip.name, clip);
    dressModel();
    measure();
    frame(new THREE.Vector3(0.45, 0.22, 1));
    return object;
  }

  async function loadGlb(url) {
    const gltf = await new GLTFLoader().loadAsync(url);
    return setModel(gltf.scene, { clips: gltf.animations });
  }

  function rig(next) {
    joints = next || {};
    onPose = typeof next?.onPose === "function" ? next.onPose : null;
    jointRest = new Map();
    for (const group of [joints.head, joints.twist, joints.arms, joints.legs]) {
      for (const node of [group].flat()) if (node) jointRest.set(node, node.quaternion.clone());
    }
  }

  const turn = new THREE.Quaternion();
  const AXES = {
    x: new THREE.Vector3(1, 0, 0),
    y: new THREE.Vector3(0, 1, 0),
    z: new THREE.Vector3(0, 0, 1),
  };
  function bend(node, axis, degrees) {
    if (!node) return;
    turn.setFromAxisAngle(AXES[axis], (Number(degrees) || 0) * THREE.MathUtils.DEG2RAD);
    node.quaternion.copy(jointRest.get(node)).multiply(turn);
  }
  function pose(values = {}) {
    bend(joints.head, "y", values.head);
    bend(joints.twist, "y", values.twist);
    [joints.arms].flat().forEach((node, i) => bend(node, "z", (i % 2 ? 1 : -1) * values.arms));
    [joints.legs].flat().forEach((node, i) => bend(node, "x", (i % 2 ? 1 : -1) * values.legs));
    onPose?.(values);
  }

  /** `source` is a pose function of 0..1, or a ready AnimationClip. */
  function addClip(name, source, options = {}) {
    if (!model) throw new Error("Call setModel before addClip.");
    const clip = typeof source === "function" ? bakeClip(name, source, model, options) : source;
    clip.name = name;
    if (!clip.tracks.length) throw new Error(`Clip "${name}" does not move anything.`);
    clip.userData = { ...clip.userData, loop: options.loop ?? !ONE_SHOT.test(name) };
    clips.set(name, clip);
    return clip;
  }
  function play(name = "idle") {
    const clip = clips.get(name);
    if (!clip || !mixer) return false;
    const next = mixer.clipAction(clip);
    if (current && current !== next) current.fadeOut(0.15);
    const loop = clip.userData?.loop ?? !ONE_SHOT.test(name);
    next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    next.clampWhenFinished = true;
    next.reset().setEffectiveWeight(1).play();
    next.paused = false;
    current = next;
    return true;
  }
  function scrub(t) {
    if (!current) play(clips.keys().next().value);
    if (!current) return;
    current.paused = true;
    current.time = Math.min(0.9999, Math.max(0, Number(t) || 0)) * current.getClip().duration;
    mixer.update(0);
  }

  async function exportGlb() {
    return withPlainModel((root) =>
      new GLTFExporter().parseAsync(root, {
        binary: true,
        onlyVisible: false,
        animations: [...clips.values()],
      }),
    );
  }
  async function exportStl() {
    return withPlainModel((root) => {
      // Slicers read millimeters with Z up.
      const parent = root.parent;
      const plate = new THREE.Group();
      plate.rotation.x = Math.PI / 2;
      plate.scale.setScalar(view.units === "mm" ? 1 : 1000);
      plate.add(root);
      plate.updateMatrixWorld(true);
      const data = new STLExporter().parse(plate, { binary: true });
      parent.add(root);
      root.updateMatrixWorld(true);
      return data.buffer;
    });
  }
  async function exportPng() {
    const shown = grid?.visible;
    if (grid) grid.visible = false;
    renderer.render(scene, camera);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (grid) grid.visible = Boolean(shown);
    return blob;
  }
  function textures() {
    const found = new Map();
    eachMesh(model, (mesh) => {
      for (const material of [originals.get(mesh) || mesh.material].flat()) {
        for (const name of TEXTURE_SLOTS) {
          const texture = material[name];
          if (texture?.image && !found.has(texture.source)) {
            found.set(texture.source, { image: texture.image, slot: name });
          }
        }
      }
    });
    return [...found.values()];
  }
  async function exportTextures() {
    const files = [];
    for (const { image, slot: name } of textures()) {
      const sheet = document.createElement("canvas");
      sheet.width = image.width;
      sheet.height = image.height;
      sheet.getContext("2d").drawImage(image, 0, 0);
      const blob = await new Promise((resolve) => sheet.toBlob(resolve, "image/png"));
      const label = name === "map" ? "albedo" : name.replace(/Map$/, "");
      files.push({
        name: `${label}-${files.length + 1}.png`,
        bytes: new Uint8Array(await blob.arrayBuffer()),
      });
    }
    if (!files.length) throw new Error("This model has no textures.");
    return zip(files);
  }

  /** Counts read from the geometry. Holes and printability are measured on the exported GLB. */
  function stats() {
    let verts = 0;
    let tris = 0;
    let parts = 0;
    const materials = new Set();
    eachMesh(model, (mesh) => {
      const { index, attributes } = mesh.geometry;
      const copies = mesh.isInstancedMesh ? mesh.count : 1;
      verts += (attributes.position?.count || 0) * copies;
      tris += Math.floor((index?.count ?? attributes.position?.count ?? 0) / 3) * copies;
      parts++;
      for (const material of [originals.get(mesh) || mesh.material].flat()) materials.add(material);
    });
    const size = model
      ? new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3())
      : new THREE.Vector3();
    return {
      mode: "3d",
      topology: "triangle",
      verts,
      tris,
      faces: tris,
      parts,
      materials: materials.size,
      textures: textures().length,
      clips: [...clips.keys()],
      units: view.units,
      scale: Number(Math.max(size.x, size.y, size.z).toFixed(3)),
    };
  }

  const api = {
    ownsZoom: true,
    mode() {},
    wireframe(on) {
      view.wire = Boolean(on);
      dressModel();
    },
    orbit(on) {
      controls.enabled = on !== false;
    },
    zoom(scale) {
      camera.zoom = Math.max(0.05, Number(scale) || 1);
      camera.updateProjectionMatrix();
    },
    camera(name) {
      if (name === "front") frame(new THREE.Vector3(0, 0, 1));
      else if (name === "side") frame(new THREE.Vector3(1, 0, 0));
      else if (name === "top") frame(new THREE.Vector3(0, 1, 0.001));
      else frame(new THREE.Vector3(0.45, 0.22, 1));
    },
    grid(on) {
      view.grid = Boolean(on);
      if (grid) grid.visible = view.grid;
    },
    material(id) {
      view.material = id;
      dressModel();
    },
    lights(id) {
      key.intensity = id === "key" ? 2.6 : id === "rim" ? 0.4 : 1.3;
      fill.intensity = id === "default" ? 0.25 : 0.05;
      rim.intensity = id === "rim" ? 4 : 0;
      scene.environmentIntensity = id === "default" ? 0.45 : 0.15;
    },
    units(id) {
      view.units = id === "mm" ? "mm" : "m";
    },
    background() {}, // The canvas is transparent, so the host's backdrop shows through.
    isolate(part) {
      view.part = part || "all";
      dressModel();
    },
    pose,
    play,
    pause() {
      if (current) current.paused = true;
    },
    speed(rate) {
      speed = Number(rate) > 0 ? Number(rate) : 1;
    },
    scrub,
    exportGlb,
    exportPng,
    exportStl,
    exportTextures,
    get stats() {
      return stats();
    },
  };
  window.__locusAsset = api;

  function resize() {
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    const before = renderer.getSize(new THREE.Vector2());
    if (before.x === width && before.y === height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  window.addEventListener("resize", resize);
  resize();
  let last = performance.now();
  renderer.setAnimationLoop((now) => {
    const delta = Math.min(0.1, (now - last) / 1000);
    last = now;
    resize();
    mixer?.update(delta * speed);
    opts.onFrame?.(delta);
    controls.update();
    renderer.render(scene, camera);
  });

  return {
    THREE,
    scene,
    camera,
    renderer,
    controls,
    get model() {
      return model;
    },
    setModel,
    loadGlb,
    rig,
    addClip,
    play,
    api,
  };
}
