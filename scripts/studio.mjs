// One entry point for every video engine in this repo. The engine is chosen by where the project lives:
//   src/projects/<slug>/project.json  -> Remotion   ({ "composition": "<CompositionId>" })
//   hyperframes/<slug>/hyperframes.json -> HyperFrames
// Usage: npm run studio -- list | new hyperframes <slug> [init args] | preview <slug> | render <slug> [engine args]
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ENGINES = {
  remotion: {
    dir: "src/projects",
    find: (slug) => {
      const f = join("src/projects", slug, "project.json");
      return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
    },
    preview: (slug, p) => ["remotion", ["studio"]],
    render: (slug, p, extra) => ["remotion", ["render", p.composition, `out/${slug}.mp4`, ...extra]],
  },
  hyperframes: {
    dir: "hyperframes",
    find: (slug) => (existsSync(join("hyperframes", slug, "hyperframes.json")) ? {} : null),
    preview: (slug) => ["hyperframes", ["preview", join("hyperframes", slug)]],
    render: (slug, p, extra) => ["hyperframes", ["render", join("hyperframes", slug), "-o", `out/${slug}.mp4`, ...extra]],
  },
};

// Usage data stays off unless the user opts in (set HYPERFRAMES_NO_TELEMETRY=0 to allow).
const env = { HYPERFRAMES_NO_TELEMETRY: "1", ...process.env };
const run = (bin, args) => {
  const r = spawnSync("npx", ["--no-install", bin, ...args], { stdio: "inherit", env, shell: true });
  process.exit(r.status ?? 1);
};
const locate = (slug) => {
  const hits = Object.entries(ENGINES).flatMap(([name, e]) => {
    const p = e.find(slug);
    return p ? [[name, p]] : [];
  });
  if (hits.length !== 1) {
    console.error(hits.length ? `"${slug}" exists in several engines: ${hits.map((h) => h[0]).join(", ")}` : `no project "${slug}" (try: npm run studio -- list)`);
    process.exit(2);
  }
  return hits[0];
};

const [cmd, a, b, ...rest] = process.argv.slice(2);
if (cmd === "list") {
  for (const [name, e] of Object.entries(ENGINES)) {
    const slugs = existsSync(e.dir) ? readdirSync(e.dir).filter((s) => e.find(s)) : [];
    console.log(`${name.padEnd(12)} ${slugs.join("  ") || "-"}`);
  }
} else if (cmd === "new" && a === "hyperframes" && b) {
  if (Object.values(ENGINES).some((e) => e.find(b))) {
    console.error(`"${b}" already exists`);
    process.exit(2);
  }
  const r = spawnSync("npx", ["--no-install", "hyperframes", "init", join("hyperframes", b), "--non-interactive", "--skip-skills", ...rest], { stdio: "inherit", env, shell: true });
  if (r.status === 0) {
    // Pin the per-project scripts to the repo's locked CLI instead of `npx hyperframes@x`.
    const pkg = join("hyperframes", b, "package.json");
    if (existsSync(pkg)) {
      const j = JSON.parse(readFileSync(pkg, "utf8"));
      j.scripts = { dev: "hyperframes preview", check: "hyperframes check", render: "hyperframes render" };
      writeFileSync(pkg, JSON.stringify(j, null, 2) + "\n");
    }
  }
  process.exit(r.status ?? 1);
} else if (cmd === "new" && a === "remotion" && b) {
  console.log(`Remotion projects are hand-registered:\n  1. src/projects/${b}/ (+ project.json {"composition":"<Id>"})\n  2. <Composition id="<Id>"> in src/Root.tsx\n  3. assets in public/${b}/ (git-ignored)`);
} else if ((cmd === "preview" || cmd === "render") && a) {
  const [name, p] = locate(a);
  const [bin, args] = ENGINES[name][cmd](a, p, [b, ...rest].filter(Boolean));
  run(bin, args);
} else {
  console.log("usage: npm run studio -- list | new <hyperframes|remotion> <slug> [args] | preview <slug> | render <slug> [args]");
  process.exit(cmd ? 2 : 0);
}
