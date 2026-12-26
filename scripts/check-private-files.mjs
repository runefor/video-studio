import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// Keep reviewed path and blob pairs usable in checkouts without the old history.
const bundledMedia = JSON.parse(readFileSync(new URL("./reviewed-skill-media.json", import.meta.url), "utf8"));
const projectDirectory = /^(?:private|public|references|out|dist|node_modules|\.remotion|\.bkit)(?:\/|$)|^hyperframes\/[^/]+\/(?:renders|\.hyperframes)(?:\/|$)/i;
const localFile = /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|credentials(?:\.json)?|id_(?:rsa|ed25519|ecdsa)|copy\.md|video\.json)$|\.(?:log|key|pem|p12|pfx|kdbx)$/i;
const mediaFile = /\.(?:mp4|mov|webm|mkv|avi|m4v|wav|mp3|m4a|aac|flac|ogg|opus|aif[fc]?|jpg|jpeg|png|gif|webp|psd|exr|avif|heic|svg|tiff?|bmp|woff2?|ttf|otf|glb|gltf|blend|cube|pdf|mts|m2ts|mxf|3gp|mpe?g|wmv|braw|r3d|caf|wma|dng|cr[23]|nef|arw|heif|ai|indd|sketch|fig|srt|vtt|ass|smi|docx?|pptx?|xlsx?|hwpx?|odt|odp|ods|rtf|pages|numbers|key|csv|zip|7z|rar|tar|gz)$/i;
const installedRuntime = ".agents/skills/motionmaxxing/runtime/vendor/gsap.min.js";

function gitRecords(args) {
  return execFileSync("git", args, {encoding: "utf8", maxBuffer: 8 * 1024 * 1024})
    .split("\0").filter(Boolean);
}

function splitRecord(record) {
  const separator = record.indexOf("\t");
  return [record.slice(0, separator).split(" "), record.slice(separator + 1)];
}

const violations = gitRecords(["ls-files", "--stage", "-z"]).flatMap(record => {
  const [[mode, blob], path] = splitRecord(record);
  if (projectDirectory.test(path) || localFile.test(path) || path.toLowerCase() === installedRuntime) return [path];
  if (mediaFile.test(path) && bundledMedia[path] !== `${mode} ${blob}`) return [path];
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
