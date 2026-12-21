import { join } from "node:path";

export const ASSETS_PATH = "/assets/";

const PLAIN_FILE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

export function builtCabinet(dist: string) {
  return {
    page: async (): Promise<Response> => {
      const page = Bun.file(join(dist, "index.html"));
      if (!(await page.exists())) return notBuilt();
      return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } });
    },
    asset: async (req: Request): Promise<Response> => {
      const name = new URL(req.url).pathname.slice(ASSETS_PATH.length);
      if (!PLAIN_FILE_NAME.test(name)) return new Response("Not found", { status: 404 });
      const asset = Bun.file(join(dist, "assets", name));
      if (!(await asset.exists())) return new Response("Not found", { status: 404 });
      return new Response(asset, { headers: { "content-type": asset.type, "cache-control": "private, max-age=31536000, immutable" } });
    },
  };
}

function notBuilt(): Response {
  return new Response("The cabinet is not built: run bun run cabinet:build", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
}
