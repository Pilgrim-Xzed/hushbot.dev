import { expect, test } from "vitest";
import {
  appOrigin,
  availabilityAnswerHtml,
  downloadAnswerHtml,
  macDownloadHtml,
  publishedRelease,
  publishedVersion,
} from "./download";
import { fillPlaceholders } from "./fill";

const ORIGIN = "https://app.example.test";

test("the download goes live only with both the app's origin and a published version", () => {
  expect(publishedRelease(undefined, undefined)).toBeNull();
  expect(publishedRelease(ORIGIN, "")).toBeNull();
  expect(publishedRelease(ORIGIN, undefined)).toBeNull();
  expect(publishedRelease(undefined, "0.1.5")).toBeNull();
  expect(publishedRelease(`${ORIGIN}/some/path`, " 0.1.5 ")).toEqual({
    origin: ORIGIN,
    version: "0.1.5",
  });
});

test("without a release, Download for Mac stays a disabled button with no caption", () => {
  const html = macDownloadHtml(publishedRelease(ORIGIN, ""));
  expect(html).toContain("<button");
  expect(html).toContain("disabled");
  expect(html).not.toContain("Coming soon");
  expect(html).not.toContain("download-status");
  expect(html).not.toContain("href=");
});

test("with a release, it links to the stable download address with no caption", () => {
  const html = macDownloadHtml(publishedRelease(ORIGIN, "0.1.5"));
  expect(html).toContain(`href="${ORIGIN}/desktop/download/mac"`);
  expect(html).not.toContain("disabled");
  expect(html).not.toContain("download-status");
  expect(html).not.toContain("v0.1.5");
});

test("both FAQ answers flip with the release, and say coming soon until then", () => {
  expect(availabilityAnswerHtml(null)).toContain("Hush is opening soon.");
  expect(downloadAnswerHtml(null)).toContain("Not yet. The Mac app is coming soon.");
  const release = publishedRelease(ORIGIN, "0.1.5");
  expect(availabilityAnswerHtml(release)).toContain(`href="${ORIGIN}/desktop/download/mac"`);
  expect(availabilityAnswerHtml(release)).not.toContain("opening soon");
  expect(downloadAnswerHtml(release)).toContain("v0.1.5 is ready");
  expect(downloadAnswerHtml(release)).toContain(`href="${ORIGIN}/desktop/download/mac"`);
});

test("only a plain http(s) origin and an x.y.z version are accepted", () => {
  expect(appOrigin("")).toBeNull();
  expect(appOrigin("not a url")).toBeNull();
  expect(appOrigin("javascript:alert(1)")).toBeNull();
  expect(appOrigin("http://127.0.0.1:3102")).toBe("http://127.0.0.1:3102");
  expect(publishedVersion("0.1")).toBeNull();
  expect(publishedVersion('0.1.5"><script>')).toBeNull();
  expect(publishedVersion("1.2.3")).toBe("1.2.3");
});

test("placeholders take their content literally, `$` patterns included", () => {
  const content = "Quoting with $'x', $& and $$ works.";
  expect(fillPlaceholders("a<x></x>b", [["<x></x>", () => content]])).toBe(`a${content}b`);
  expect(fillPlaceholders("plain", [["<x></x>", () => "never read"]])).toBe("plain");
});
