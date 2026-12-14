import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";

if (process.env.VERCEL) {
  console.log("Vercel environment detected; skipping standalone Node server bundling.");
  process.exit(0);
}

const outApiDir = path.resolve(".output/api");
fs.mkdirSync(outApiDir, { recursive: true });

// Bundle Neon DB engine for hf-server.mjs
await build({
  entryPoints: ["src/lib/neon-db.ts"],
  outfile: ".output/neon-db.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  packages: "external",
});

// Bundle all /api/*.ts and /src/api-handlers/*.ts endpoints into .output/api/*.mjs
const apiFiles = fs
  .readdirSync("api")
  .filter((f) => f.endsWith(".ts"))
  .map((f) => path.join("api", f));

if (fs.existsSync("src/api-handlers")) {
  for (const f of fs.readdirSync("src/api-handlers")) {
    if (f.endsWith(".ts")) apiFiles.push(path.join("src/api-handlers", f));
  }
}

if (apiFiles.length > 0) {
  await build({
    entryPoints: apiFiles,
    outdir: outApiDir,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    packages: "external",
    outExtension: { ".js": ".mjs" },
  });
}

console.log(`Built .output/neon-db.mjs and ${apiFiles.length} API handlers into .output/api/`);
