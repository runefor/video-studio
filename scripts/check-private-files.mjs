import { execFileSync } from "node:child_process";

// Exact path and blob pairs from the inventory review. This preserves existing
// skill assets without approving their redistribution or allowing new media.
const inventoryRevision = "925d1252a6d341a98621b32106532bcfdb5c126a";
const projectDirectory = /^(?:private|public|references|out|dist|node_modules|\.remotion|\.bkit)(?:\/|$)|^hyperframes\/[^/]+\/(?:renders|\.hyperframes)(?:\/|$)/i;
const localFile = /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|credentials(?:\.json)?|id_(?:rsa|ed25519|ecdsa)|copy\.md|video\.json)$|\.(?:log|key|pem|p12|pfx|kdbx)$/i;
const mediaFile = /\.(?:mp4|mov|webm|mkv|avi|m4v|wav|mp3|m4a|aac|flac|ogg|opus|aif[fc]?|jpg|jpeg|png|gif|webp|psd|exr|avif|heic|svg|tiff?|bmp|woff2?|ttf|otf|glb|gltf|blend|cube|pdf|zip|7z|rar|tar|gz)$/i;

function gitRecords(args) {
  return execFileSync("git", args, {encoding: "utf8", maxBuffer: 8 * 1024 * 1024})
    .split("\0").filter(Boolean);
}

function splitRecord(record) {
  const separator = record.indexOf("\t");
  return [record.slice(0, separator).split(" "), record.slice(separator + 1)];
}

const bundledMedia = new Map(
  gitRecords(["ls-tree", "-rz", inventoryRevision, "--", ".agents/skills"]).map(record => {
    const [[mode, , blob], path] = splitRecord(record);
    return [path, `${mode} ${blob}`];
  }),
);
const violations = gitRecords(["ls-files", "--stage", "-z"]).flatMap(record => {
  const [[mode, blob], path] = splitRecord(record);
  if (projectDirectory.test(path) || localFile.test(path)) return [path];
  if (mediaFile.test(path) && bundledMedia.get(path) !== `${mode} ${blob}`) return [path];
  return [];
});

if (violations.length) {
  console.error(`${violations.length} tracked private or unreviewed artifact path(s).`);
  if (!process.argv.includes("--redact-paths")) {
    for (const path of violations) console.error(JSON.stringify(path));
  }
  process.exitCode = 1;
} else {
  console.log("Tracked artifact paths passed the privacy check.");
}
