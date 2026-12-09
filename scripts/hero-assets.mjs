import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { PlanError } from "../src/prompt/scene-schema.mjs";
import { resolveLocalAsset } from "./local-assets.mjs";
import { verifyModelManifest } from "./asset-manifest.mjs";

const maxBytes = 16 * 1024 * 1024;
const maxElements = 1_000_000;

function glbDocument(data) {
  if (data.length < 28 || data.readUInt32LE(0) !== 0x46546c67 ||
      data.readUInt32LE(4) !== 2 || data.readUInt32LE(8) !== data.length) return;
  const jsonSize = data.readUInt32LE(12);
  const next = 20 + jsonSize;
  if (jsonSize % 4 || next + 8 > data.length || data.readUInt32LE(16) !== 0x4e4f534a ||
      data.readUInt32LE(next + 4) !== 0x004e4942) return;
  const binarySize = data.readUInt32LE(next);
  if (next + 8 + binarySize !== data.length) return;
  const document = JSON.parse(data.toString("utf8", 20, next));
  if (document?.buffers?.length !== 1 || !Number.isInteger(document.buffers[0]?.byteLength) ||
      document.buffers[0].byteLength < 1 || document.buffers[0].byteLength > binarySize) return;
  return document;
}

function hasExternalResource(document) {
  const pending = [document];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== "object") continue;
    if (Object.hasOwn(value, "uri") || Object.hasOwn(value, "extensions")) return true;
    for (const [key, child] of Object.entries(value)) {
      if (key !== "extras") pending.push(child);
    }
  }
  return false;
}

export function loadHeroAsset(layer, assetsDir, slug) {
  const file = resolveLocalAsset(assetsDir, layer.asset, slug);
  const fd = openSync(file, "r");
  let data;
  try {
    const {size} = fstatSync(fd);
    if (size > maxBytes) throw new PlanError("RESOURCE_LIMIT", `Model ${layer.id} exceeds the 16 MiB GLB budget`);
    data = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const count = readSync(fd, data, offset, size - offset, null);
      if (!count) throw new PlanError("INVALID_MODEL", `Model ${layer.id} changed while being staged`);
      offset += count;
    }
  } finally {
    closeSync(fd);
  }
  if (layer.manifest) verifyModelManifest(layer, data, assetsDir, slug);
  let model;
  try {
    model = glbDocument(data);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new PlanError("INVALID_MODEL", `Model ${layer.id} has invalid GLB JSON`);
  }
  if (model?.asset?.version !== "2.0" || !Array.isArray(model.meshes) || !model.meshes.length ||
      model.meshes.some(mesh => !Array.isArray(mesh?.primitives) || mesh.primitives.some(primitive => !primitive?.attributes)) ||
      (model.materials !== undefined && (!Array.isArray(model.materials) || model.materials.some(material => !material))) ||
      !Array.isArray(model.nodes) || !model.nodes.some(node => Number.isInteger(node?.mesh)) ||
      !Array.isArray(model.accessors) || !model.accessors.length ||
      model.accessors.some(accessor => !Number.isSafeInteger(accessor?.count) || accessor.count < 1)) {
    throw new PlanError("INVALID_MODEL", `Model ${layer.id} must be a GLB 2.0 file with mesh geometry and an embedded buffer`);
  }
  if (model.accessors.reduce((sum, accessor) => sum + accessor.count, 0) > maxElements) {
    throw new PlanError("RESOURCE_LIMIT", `Model ${layer.id} exceeds the accessor element budget`);
  }
  if (model.nodes.length > 256 || model.meshes.reduce((sum, mesh) => sum + mesh.primitives.length, 0) > 128) {
    throw new PlanError("RESOURCE_LIMIT", `Model ${layer.id} exceeds the node or primitive budget`);
  }
  checkNodeHierarchy(model.nodes, layer.id);
  if (["images", "textures", "skins", "animations", "extensionsUsed", "extensionsRequired"].some(key => model[key]?.length) ||
      model.meshes.some(mesh => mesh?.primitives?.some(primitive => primitive.targets?.length)) ||
      model.materials?.some(material => material.alphaMode && material.alphaMode !== "OPAQUE") ||
      hasExternalResource(model)) {
    throw new PlanError("UNSUPPORTED_MODEL", `Model ${layer.id} must use static opaque geometry, embedded buffers and untextured PBR materials`);
  }
  // Authored normals carry hard edges. UV sets are inert without textures (which are rejected), so
  // exporters may keep them. Tangents, vertex colors and skinning would render differently and fail.
  for (const primitive of model.meshes.flatMap(mesh => mesh.primitives)) {
    const names = Object.keys(primitive.attributes);
    const extra = names.filter(name => name !== "POSITION" && name !== "NORMAL" && !/^TEXCOORD_\d+$/.test(name));
    if ((primitive.mode ?? 4) !== 4 || extra.length || !names.includes("POSITION") || !names.includes("NORMAL")) {
      throw new PlanError("UNSUPPORTED_MODEL", `Model ${layer.id} primitives must be triangles with only POSITION, NORMAL and unused TEXCOORD_n attributes, found ${names.join(", ")}`);
    }
  }
  return data;
}

function checkNodeHierarchy(nodes, layerId) {
  const parents = Array(nodes.length).fill(-1);
  const invalid = () => new PlanError("INVALID_MODEL", `Model ${layerId} needs a valid, acyclic node hierarchy`);
  for (const [index, node] of nodes.entries()) {
    const children = node?.children ?? [];
    if (!node || !Array.isArray(children)) throw invalid();
    for (const child of children) {
      if (!Number.isInteger(child) || child < 0 || child >= nodes.length || parents[child] !== -1) throw invalid();
      parents[child] = index;
    }
  }
  for (let index = 0; index < parents.length; index++) {
    let next = index;
    let depth = 0;
    while (next !== -1) {
      if (++depth > nodes.length) throw invalid();
      next = parents[next];
    }
  }
}
