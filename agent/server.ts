import type { Config } from "./config.ts";
import { WEBHOOK_PATH, type Webhook } from "./webhook.ts";
import type { cabinetRoutes } from "./cabinet/routes.ts";

export function startServer(config: Config, webhook: Webhook, cabinet: ReturnType<typeof cabinetRoutes>) {
  return Bun.serve({
    port: config.port,
    routes: {
      "/health": () => Response.json({ ok: true }),
      [WEBHOOK_PATH]: { POST: (req) => webhook.handle(req) },
      ...cabinet,
    },
    fetch: () => new Response("Not found", { status: 404 }),
  });
}
