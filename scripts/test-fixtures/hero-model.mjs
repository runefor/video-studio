import { createHash } from "node:crypto";

// Bundle v1 manifest for this repository's own synthetic solid (MIT); mirrors the compiler's published contract.
export function heroManifest(glb, edit = manifest => manifest) {
  const sha256 = createHash("sha256").update(glb).digest("hex");
  return Buffer.from(JSON.stringify(edit({
    manifest_version: 1, asset_id: "hero-prop", profile: "static-prop-v1",
    coordinate_space: {forward: "+Z", handedness: "right", meters_per_unit: 1, up: "+Y"},
    geometry: {origin_m: [0, 0, 0], bounds_m: [[-1.2, -0.8, -0.95], [0.8, 1.15, 0.65]], mesh_parts: 1, triangles: 4},
    formats: {glb: "asset.glb"},
    materials: {metal: {name: "metal", maps: {}}},
    provenance: {origin: "asset-forge-synthetic", license: "LicenseRef-AssetForge-Private",
      blender: {version: "5.2.3", build_hash: "000000000000"}},
    files: {"asset.glb": {sha256, size_bytes: glb.length, kind: "glb"},
      "reports/geometry.json": {sha256: "0".repeat(64), size_bytes: 2, kind: "report"}},
    validation: {geometry: {status: "pass", evidence: "reports/geometry.json"}, glb_import: {status: "pass", evidence: "reports/geometry.json"},
      fbx_import: {status: "unsupported"}, unity: {status: "not_run"}, device: {status: "not_run"}},
  })));
}

// Original asymmetric solid with flat normals and a metallic PBR material.
export function heroGlb(edit = doc => doc) {
  const points = [[-1.2, -0.8, 0.65], [0.8, -0.65, 0.65], [0.05, 1.15, 0.4], [-0.45, -0.2, -0.95]];
  const faces = [[0, 1, 2], [1, 3, 2], [3, 0, 2], [0, 3, 1]];
  const vertices = [];
  const normals = [];
  for (const face of faces) {
    const [a, b, c] = face.map(index => points[index]);
    const u = b.map((value, i) => value - a[i]);
    const v = c.map((value, i) => value - a[i]);
    const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const normal = cross.map(value => value / Math.hypot(...cross));
    for (const point of [a, b, c]) {
      vertices.push(...point);
      normals.push(...normal);
    }
  }
  const length = vertices.length * 4;
  const document = edit({
    asset: {version: "2.0"}, scene: 0, scenes: [{nodes: [0]}], nodes: [{mesh: 0}],
    meshes: [{primitives: [{attributes: {POSITION: 0, NORMAL: 1}, material: 0}]}],
    materials: [{pbrMetallicRoughness: {baseColorFactor: [0.38, 0.17, 0.08, 1], metallicFactor: 0.72, roughnessFactor: 0.32}}],
    accessors: [
      {bufferView: 0, componentType: 5126, count: 12, type: "VEC3", min: [-1.2, -0.8, -0.95], max: [0.8, 1.15, 0.65]},
      {bufferView: 1, componentType: 5126, count: 12, type: "VEC3"},
    ],
    bufferViews: [{buffer: 0, byteLength: length}, {buffer: 0, byteOffset: length, byteLength: length}],
    buffers: [{byteLength: length * 2}],
  });
  const json = Buffer.from(JSON.stringify(document));
  const padded = Math.ceil(json.length / 4) * 4;
  const bytes = Buffer.alloc(28 + padded + length * 2);
  bytes.writeUInt32LE(0x46546c67, 0);
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(padded, 12);
  bytes.writeUInt32LE(0x4e4f534a, 16);
  json.copy(bytes, 20);
  bytes.fill(0x20, 20 + json.length, 20 + padded);
  bytes.writeUInt32LE(length * 2, 20 + padded);
  bytes.writeUInt32LE(0x004e4942, 24 + padded);
  [...vertices, ...normals].forEach((value, i) => bytes.writeFloatLE(value, 28 + padded + i * 4));
  return bytes;
}
