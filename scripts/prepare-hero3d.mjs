import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

// A film can copy the entire runtime and serve it offline using its existing URLs.
const modules = new URL("../node_modules/", import.meta.url);
const motionVendor = new URL("../.agents/skills/motionmaxxing/runtime/vendor/", import.meta.url);
mkdirSync(motionVendor, { recursive: true });
copyFileSync(
  new URL("gsap/dist/gsap.min.js", modules),
  new URL("gsap.min.js", motionVendor),
);
const vendor = new URL("../.agents/skills/motionmaxxing/runtime/hero3d/vendor/dist/", import.meta.url);
mkdirSync(vendor, { recursive: true });
for (const file of ["three.core.js", "three.module.js"]) {
  copyFileSync(new URL(`three/build/${file}`, modules), new URL(file, vendor));
}
const fontLibrary = readFileSync(new URL("opentype.js/dist/opentype.module.js", modules), "utf8");
writeFileSync(new URL("opentype.module.js", vendor), fontLibrary.replace("//# sourceMappingURL=opentype.module.js.map\n", ""));
