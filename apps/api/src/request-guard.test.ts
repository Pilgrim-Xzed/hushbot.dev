import { describe, expect, it } from "vitest";
import { resolveWebOrigins } from "./request-guard.js";

describe("resolveWebOrigins", () => {
  it("defaults to the local web app", () => {
    expect(resolveWebOrigins({})).toEqual(["http://127.0.0.1:5175", "http://localhost:5175"]);
    expect(resolveWebOrigins({ WEB_PORT: "5285" })).toEqual([
      "http://127.0.0.1:5285",
      "http://localhost:5285",
    ]);
  });

  it("uses HUSH_WEB_ORIGINS when set", () => {
    expect(
      resolveWebOrigins({
        HUSH_WEB_ORIGINS: " https://hush.example.test/ , http://127.0.0.1:5175 ,",
        WEB_PORT: "5285",
      }),
    ).toEqual(["https://hush.example.test", "http://127.0.0.1:5175"]);
    expect(resolveWebOrigins({ HUSH_WEB_ORIGINS: " , " })).toEqual([
      "http://127.0.0.1:5175",
      "http://localhost:5175",
    ]);
  });
});
