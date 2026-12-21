import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApi } from "../api.ts";
import { ContactBook } from "../cases/contacts.ts";
import { IN_MEMORY, openStore, type Store } from "../store/db.ts";
import { cabinetRoutes } from "./routes.ts";
import { withAgencyName } from "./static.ts";

const PASSWORD = "s3cret";
const PAGE = '<!doctype html><head><title>Cabinet</title></head><div id="root"></div><script type="module" src="/assets/index-abc.js"></script>';
const SCRIPT = "console.log('cabinet')";

function request(path: string, password?: string): Request {
  const headers = password ? { authorization: `Basic ${btoa(`anyone:${password}`)}` } : undefined;
  return new Request(`http://127.0.0.1${path}`, { headers });
}

describe("cabinet routes", () => {
  let store: Store | undefined;
  let root: string;
  let dist: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "lettings-cabinet-"));
    dist = join(root, "dist");
    mkdirSync(join(dist, "assets"), { recursive: true });
    writeFileSync(join(dist, "index.html"), PAGE);
    writeFileSync(join(dist, "assets", "index-abc.js"), SCRIPT);
    writeFileSync(join(root, "secret"), "not for the browser");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  afterEach(() => {
    store?.close();
    store = undefined;
  });

  function routes(from = dist) {
    store = openStore(IN_MEMORY);
    return cabinetRoutes({ store, contacts: new ContactBook(createApi({ baseUrl: "http://127.0.0.1:9", apiKey: "k" })), password: PASSWORD, dist: from });
  }

  test("asks for the password before the app, its files or its data", async () => {
    const cabinet = routes();
    for (const answer of [cabinet["/"](request("/")), cabinet["/assets/:file"](request("/assets/index-abc.js")), cabinet["/api/cabinet"](request("/api/cabinet", "wrong"))]) {
      const response = await answer;
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain("Basic");
    }
  });

  test("answers the cabinet's data as JSON with the password", async () => {
    const response = await routes()["/api/cabinet"](request("/api/cabinet", PASSWORD));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ serverTime: null, estimatedTime: null, casesForYou: [], unsureMail: [], failedMail: [], working: [], closed: [], notACase: [] });
  });

  test("serves the built page uncached and its files cached for good, with the password", async () => {
    const cabinet = routes();
    const page = await cabinet["/"](request("/", PASSWORD));
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toStartWith("text/html");
    expect(page.headers.get("cache-control")).toBe("no-cache");
    expect(await page.text()).toBe(PAGE.replace("</head>", '<meta name="agency" content="Harbour Lane Lettings" /></head>'));

    const script = await cabinet["/assets/:file"](request("/assets/index-abc.js", PASSWORD));
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toStartWith("text/javascript");
    expect(script.headers.get("cache-control")).toContain("immutable");
    expect(await script.text()).toBe(SCRIPT);
  });

  test("answers 404 for a file the build did not make", async () => {
    expect((await routes()["/assets/:file"](request("/assets/missing.js", PASSWORD))).status).toBe(404);
  });

  test("refuses a file name that would leave the assets folder", async () => {
    const cabinet = routes();
    for (const path of ["/assets/..%2Fsecret", "/assets/..%2F..%2Fsecret", "/assets/%2E%2E%2Fsecret", "/assets/.hidden"]) {
      const response = await cabinet["/assets/:file"](request(path, PASSWORD));
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("not for the browser");
    }
  });

  test("says the cabinet is not built, instead of failing, when its page is missing", async () => {
    const cabinet = routes(join(root, "never-built"));
    const page = await cabinet["/"](request("/", PASSWORD));
    expect(page.status).toBe(503);
    expect(await page.text()).toBe("The cabinet is not built: run bun run cabinet:build");
    expect((await cabinet["/api/cabinet"](request("/api/cabinet", PASSWORD))).status).toBe(200);
  });
});

test("names the agency in the page as text, never as markup", () => {
  expect(withAgencyName("<head></head>", 'Smith & "Sons" <Lettings>')).toBe(
    '<head><meta name="agency" content="Smith &amp; &quot;Sons&quot; &lt;Lettings&gt;" /></head>',
  );
});
