import { describe, expect, test } from "bun:test";
import { dirname, join, relative, resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const transpiler = new Bun.Transpiler({ loader: "tsx" });

async function runtimeImports(folder: string): Promise<{ file: string; target: string }[]> {
  const found: { file: string; target: string }[] = [];
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(join(ROOT, folder))) {
    if (file.startsWith(`dist${sep}`)) continue;
    const path = join(ROOT, folder, file);
    for (const { path: specifier } of transpiler.scanImports(await Bun.file(path).text())) {
      if (specifier.startsWith(".")) found.push({ file: relative(ROOT, path), target: relative(ROOT, resolve(dirname(path), specifier)) });
    }
  }
  return found;
}

const inside = (folder: string) => (entry: { target: string }) => entry.target.startsWith(`${folder}${sep}`);

describe("cabinet module boundary", () => {
  test("the cabinet imports nothing from the agent but types", async () => {
    const imports = await runtimeImports("cabinet");
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter(inside("agent"))).toEqual([]);
  });

  test("the agent imports nothing from the cabinet", async () => {
    const imports = await runtimeImports("agent");
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter(inside("cabinet"))).toEqual([]);
  });
});
