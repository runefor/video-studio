import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { posix } from "node:path";
import { PlanError } from "../src/prompt/scene-schema.mjs";
import { resolveLocalAsset } from "./local-assets.mjs";

// Consumer side of the external asset compiler's published bundle contract.
// Studio reads only the manifest file and the GLB it lists; it never runs the compiler.
export const supportedManifest = {
  contract: "asset-forge-bundle",
  versions: [1],
  blender: ">=5.0.0 <6.0.0",
  coordinateSpace: {handedness: "right", up: "+Y", forward: "+Z", meters_per_unit: 1},
  origins: ["asset-forge-synthetic"],
  licenses: ["LicenseRef-AssetForge-Private"],
};
const maxManifestBytes = 256 * 1024;
const v1Fields = ["manifest_version", "asset_id", "profile", "coordinate_space", "geometry", "formats", "components",
  "rig", "materials", "provenance", "files", "validation"];
const bundlePath = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*){0,3}$/;

const sha256 = data => createHash("sha256").update(data).digest("hex");
const isObject = value => value && typeof value === "object" && !Array.isArray(value);

// Verifies the pinned manifest and that `glb` is the exact GLB it lists. Throws before staging.
// ponytail: checks the fields Studio depends on instead of the full JSON schema; add a schema validator if more fields are consumed.
export function verifyModelManifest(layer, glb, assetsDir, slug) {
  const {path, sha256: pin} = layer.manifest;
  const label = `Model ${layer.id} manifest public/${slug}/${path}`;
  const fail = (code, message, details = {}) => new PlanError(code, `${label}: ${message}`, {layerId: layer.id, manifest: path, ...details});
  const unsupported = (field, message, details) => fail("UNSUPPORTED_MANIFEST", message, {field, ...details});

  const file = resolveLocalAsset(assetsDir, path, slug);
  if (statSync(file).size > maxManifestBytes) throw fail("RESOURCE_LIMIT", "exceeds the 256 KiB manifest budget");
  const bytes = readFileSync(file);
  const actual = sha256(bytes);
  if (actual !== pin) {
    throw fail("MANIFEST_HASH_MISMATCH", "does not match the pinned SHA-256. Copy the bundle again or pin the digest from its trusted manifest.sha256.", {expected: pin, actual});
  }
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));
  } catch {
    throw fail("INVALID_MANIFEST", "is not valid UTF-8 JSON");
  }
  if (!isObject(manifest)) throw fail("INVALID_MANIFEST", "must be a JSON object");
  if (!supportedManifest.versions.includes(manifest.manifest_version)) {
    throw unsupported("manifest_version", `version ${JSON.stringify(manifest.manifest_version)} is not supported. Re-export with a supported bundle version.`,
      {supported: supportedManifest.versions, actual: manifest.manifest_version ?? null});
  }
  const unknown = Object.keys(manifest).filter(key => !v1Fields.includes(key));
  if (unknown.length) throw unsupported(unknown[0], `declares fields outside bundle v1: ${unknown.join(", ")}`, {fields: unknown});
  const {coordinate_space: space, formats, files, provenance, validation} = manifest;
  if (!isObject(formats) || !isObject(files) || !isObject(provenance) || !isObject(validation) || !isObject(manifest.geometry)) {
    throw fail("INVALID_MANIFEST", "needs formats, files, geometry, provenance and validation objects");
  }

  const expectedSpace = supportedManifest.coordinateSpace;
  if (!isObject(space) || Object.keys(space).length !== 4 || Object.entries(expectedSpace).some(([key, value]) => space[key] !== value)) {
    throw unsupported("coordinate_space", "must use meters, a right-handed +Y up and +Z forward space", {supported: expectedSpace, actual: space ?? null});
  }
  const blender = provenance.blender?.version;
  const [major] = typeof blender === "string" && /^\d+\.\d+\.\d+$/.test(blender) ? blender.split(".").map(Number) : [];
  if (major !== 5) {
    throw unsupported("provenance.blender.version", `was compiled with Blender ${JSON.stringify(blender ?? null)}. Studio accepts ${supportedManifest.blender}.`,
      {supported: supportedManifest.blender, actual: blender ?? null});
  }
  if (!supportedManifest.origins.includes(provenance.origin) || !supportedManifest.licenses.includes(provenance.license)) {
    throw unsupported("provenance.license", "needs a confirmed origin and license", {
      supported: {origins: supportedManifest.origins, licenses: supportedManifest.licenses},
      actual: {origin: provenance.origin ?? null, license: provenance.license ?? null},
    });
  }
  const failed = Object.entries(validation).filter(([, check]) => check?.status === "fail").map(([name]) => name);
  if (failed.length) throw fail("INVALID_MANIFEST", `records failed compiler checks: ${failed.join(", ")}`, {checks: failed});

  // Source hash: the GLB referenced by the layer must be the exact bytes the manifest lists.
  const glbName = formats.glb;
  if (typeof glbName !== "string" || !bundlePath.test(glbName) || !glbName.endsWith(".glb") || files[glbName]?.kind !== "glb") {
    throw fail("INVALID_MANIFEST", "needs formats.glb listed in files as kind glb");
  }
  const dir = posix.dirname(path);
  const expectedAsset = dir === "." ? glbName : `${dir}/${glbName}`;
  if (layer.asset !== expectedAsset) {
    throw fail("INVALID_PLAN", `lists ${expectedAsset}; set the layer asset to that file`, {expected: expectedAsset, actual: layer.asset});
  }
  const glbHash = sha256(glb);
  if (files[glbName].size_bytes !== glb.length || files[glbName].sha256 !== glbHash) {
    throw fail("ASSET_HASH_MISMATCH", `${layer.asset} does not match the manifest SHA-256 or byte count. Copy the bundle again.`,
      {expected: files[glbName].sha256 ?? null, actual: glbHash});
  }

  // PBR color space is validated before the texture capability check, so a malformed bundle is not reported as merely unsupported.
  for (const [id, material] of Object.entries(manifest.materials ?? {})) {
    for (const [channel, name] of Object.entries(material?.maps ?? {})) {
      const expected = channel === "base_color" ? "sRGB" : "Non-Color";
      if (files[name]?.color_space !== expected) {
        throw fail("INVALID_MANIFEST", `material ${id} ${channel} map must be a listed ${expected} texture`, {material: id, channel, expected});
      }
    }
  }
  const kinds = new Set(Object.values(files).map(entry => entry?.kind));
  const components = Array.isArray(manifest.components) ? manifest.components : [];
  const rig = manifest.rig;
  const features = [
    ["textures", kinds.has("texture"), "Export constant-factor PBR materials"],
    ["lod", kinds.has("lod") || components.some(row => row?.lods?.length), "Export without LODs; Studio renders the base GLB only"],
    ["collider", kinds.has("collider") || components.some(row => row?.collider || row?.role === "collision"), "Export render geometry without collision meshes"],
    ["rig", rig !== undefined && (rig?.kind !== "rigid_hierarchy" || rig?.pose !== "authored_static"), "Export a static rigid hierarchy in its authored pose"],
  ];
  for (const [feature, used, action] of features) {
    if (used) throw unsupported(feature, `uses ${feature}, which hero3d-webgl2 does not render. ${action}, or prerender the model and use it as an image or video scene.`);
  }
}
