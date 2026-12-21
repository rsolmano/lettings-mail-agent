import { createHash, timingSafeEqual } from "node:crypto";

type Handler<R extends Request> = (req: R) => Response | Promise<Response>;

export function withPassword<R extends Request>(password: string, handler: Handler<R>): Handler<R> {
  return (req) => (hasPassword(req, password) ? handler(req) : askForPassword());
}

export function fromThisSite(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none";
  const origin = req.headers.get("origin");
  return origin === null || origin === new URL(req.url).origin;
}

function hasPassword(req: Request, password: string): boolean {
  const header = req.headers.get("authorization");
  if (!header?.startsWith("Basic ")) return false;
  const decoded = Buffer.from(header.slice("Basic ".length), "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  if (colon < 0) return false;
  return constantTimeEquals(decoded.slice(colon + 1), password);
}

function askForPassword(): Response {
  return new Response("Password required", {
    status: 401,
    headers: { "www-authenticate": 'Basic realm="Lettings Mail Agent", charset="UTF-8"' },
  });
}

function constantTimeEquals(a: string, b: string): boolean {
  const hash = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(hash(a), hash(b));
}
