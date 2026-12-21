import { join } from "node:path";
import { readPolicy } from "./rules/policy.ts";

export interface Config {
  baseUrl: string;
  apiKey: string;
  port: number;
  publicUrl: string;
  cabinetPassword: string;
  databasePath: string;
  showEstimatedTime: boolean;
  cabinetDist: string;
}

export class ConfigError extends Error {}

const DEFAULT_PORT = 4020;
const DEFAULT_DATABASE_PATH = "data/agent.sqlite";
const CLOCK_ESTIMATE_SETTINGS = ["show", "off"] as const;
export const DEFAULT_CABINET_DIST = join(import.meta.dir, "..", "cabinet", "dist");

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const missing: string[] = [];
  const required = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) missing.push(name);
    return value ?? "";
  };

  const baseUrl = required("BASE_URL");
  const apiKey = required("API_KEY");
  const publicUrl = required("AGENT_PUBLIC_URL");
  const cabinetPassword = required("CABINET_PASSWORD");
  if (missing.length > 0) {
    throw new ConfigError(`Missing environment variable(s): ${missing.join(", ")}. See .env.example.`);
  }
  const { problems } = readPolicy(env);
  if (problems.length > 0) throw new ConfigError(problems.join(" "));

  return {
    baseUrl: httpUrl("BASE_URL", baseUrl),
    apiKey,
    port: portNumber(env.AGENT_PORT),
    publicUrl: httpUrl("AGENT_PUBLIC_URL", publicUrl),
    cabinetPassword,
    databasePath: env.AGENT_DB?.trim() || DEFAULT_DATABASE_PATH,
    showEstimatedTime: clockEstimate(env.CLOCK_ESTIMATE) === "show",
    cabinetDist: env.CABINET_DIST?.trim() || DEFAULT_CABINET_DIST,
  };
}

function httpUrl(name: string, value: string): string {
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) {
    throw new ConfigError(`${name} must be an http(s) URL, got "${value}".`);
  }
  return value.replace(/\/+$/, "");
}

function portNumber(value: string | undefined): number {
  if (!value?.trim()) return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(`AGENT_PORT must be a port number, got "${value}".`);
  }
  return port;
}

function clockEstimate(value: string | undefined): (typeof CLOCK_ESTIMATE_SETTINGS)[number] {
  const setting = value?.trim().toLowerCase() || "show";
  if (!(CLOCK_ESTIMATE_SETTINGS as readonly string[]).includes(setting)) {
    throw new ConfigError(`CLOCK_ESTIMATE must be ${CLOCK_ESTIMATE_SETTINGS.join(" or ")}, got "${value}".`);
  }
  return setting as (typeof CLOCK_ESTIMATE_SETTINGS)[number];
}
