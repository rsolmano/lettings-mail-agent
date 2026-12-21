import { watch } from "node:fs";
import { rm } from "node:fs/promises";
import { relative } from "node:path";
import tailwind from "bun-plugin-tailwind";

export const CABINET_DIST = `${import.meta.dir}/dist`;

const ENTRY = `${import.meta.dir}/index.html`;
const REBUILD_DELAY_MS = 100;

export async function buildCabinet(): Promise<string[]> {
  await rm(CABINET_DIST, { recursive: true, force: true });
  const { outputs } = await Bun.build({
    entrypoints: [ENTRY],
    outdir: CABINET_DIST,
    plugins: [tailwind],
    target: "browser",
    minify: true,
    publicPath: "/",
    naming: { entry: "[name].[ext]", chunk: "assets/[name]-[hash].[ext]", asset: "assets/[name]-[hash].[ext]" },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  return outputs.map((output) => relative(CABINET_DIST, output.path));
}

async function buildAndReport(): Promise<boolean> {
  try {
    const files = await buildCabinet();
    console.log(`cabinet: built ${files.join(", ")} in ${relative(process.cwd(), CABINET_DIST) || "."}`);
    return true;
  } catch (error) {
    console.error("cabinet: build failed", error);
    return false;
  }
}

function rebuildOnChange(): void {
  let pending: Timer | undefined;
  watch(import.meta.dir, { recursive: true }, (_event, file) => {
    if (!file || file.startsWith("dist") || file.includes(".test.")) return;
    clearTimeout(pending);
    pending = setTimeout(buildAndReport, REBUILD_DELAY_MS);
  });
  console.log("cabinet: watching for changes");
}

if (import.meta.main) {
  const built = await buildAndReport();
  if (Bun.argv.includes("--watch")) rebuildOnChange();
  else if (!built) process.exit(1);
}
