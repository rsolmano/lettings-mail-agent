import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Role = "understand" | "write" | "assess";

export interface GoldenCall {
  id: number;
  purpose: string;
  model: string;
  input: unknown;
  output: unknown;
  cost: number | null;
}

export function roleOf(purpose: string): Role | null {
  const first = purpose.split(" ")[0];
  return first === "understand" || first === "write" || first === "assess" ? first : null;
}

export function goldenCalls(golden: string, role: Role): GoldenCall[] {
  const file = join(import.meta.dir, "..", "..", "data", "model-eval", golden, "model-calls.json");
  const rows = JSON.parse(readFileSync(file, "utf8")) as { id: number; data: Record<string, any> }[];
  return rows
    .filter((row) => roleOf(row.data.purpose) === role && !row.data.error && row.data.output !== undefined)
    .map((row) => ({
      id: row.id,
      purpose: row.data.purpose,
      model: row.data.model,
      input: row.data.input,
      output: row.data.output,
      cost: row.data.usage?.cost ?? null,
    }));
}
