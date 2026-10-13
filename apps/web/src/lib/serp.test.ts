import { expect, test } from "vitest";
import {
  brandOf,
  breadcrumbOf,
  breadcrumbText,
  charCount,
  hostOf,
  meterState,
  monogramOf,
  richResultOf,
  SERP_DESCRIPTION_LIMIT,
  SERP_TITLE_LIMIT,
  siteIconSrc,
  siteNameFor,
} from "./serp";

test("the site name is the title's short brand part, else the host's first label", () => {
  const url = "https://plume.example/secondary";
  expect(siteNameFor("Exam practice: WAEC, NECO | Plume", url)).toBe("Plume");
  expect(siteNameFor("Exam practice - Plume", url)).toBe("Plume");
  expect(siteNameFor("Exam practice — Plume", url)).toBe("Plume");
  expect(siteNameFor("Exam practice · Plume", url)).toBe("Plume");
  // The last separator of any kind wins.
  expect(siteNameFor("Plans - Pricing | Morrow", "https://example.com/")).toBe("Morrow");
  // No separator, or a brand part over 30 characters: the host.
  expect(siteNameFor("Exam practice for WAEC and NECO", url)).toBe("Plume");
  expect(siteNameFor("Exam practice | The friendliest exam practice site on the web", url)).toBe(
    "Plume",
  );
  expect(siteNameFor(undefined, "https://www.example.com/pricing")).toBe("Example");
  // "Self-host" carries no spaced separator.
  expect(siteNameFor("Self-host Morrow", "https://morrow.dev")).toBe("Morrow");
});

test("a part that spells the host is the brand wherever it sits", () => {
  expect(brandOf("Plume | Exam practice", "plume.example")).toBe("Plume");
  expect(brandOf("Plume - Exam practice", "www.plume.example")).toBe("Plume");
  expect(brandOf("Exam practice", "plume.example")).toBeNull();
  expect(brandOf(" | ", null)).toBeNull();
});

test("the breadcrumb is the origin and up to three decoded path segments", () => {
  expect(breadcrumbText(breadcrumbOf("https://plume.example/secondary"))).toBe(
    "https://plume.example › secondary",
  );
  expect(breadcrumbText(breadcrumbOf("https://plume.example/"))).toBe("https://plume.example");
  expect(breadcrumbOf("https://example.com/a%20b/c/?q=1#top")).toEqual({
    origin: "https://example.com",
    segments: ["a b", "c"],
  });
  expect(breadcrumbText(breadcrumbOf("https://example.com/one/two/three/four/five"))).toBe(
    "https://example.com › one › two › three › …",
  );
  // A malformed escape stays as written.
  expect(breadcrumbOf("https://example.com/100%/x").segments).toEqual(["100%", "x"]);
  expect(breadcrumbOf("example.com/pricing").origin).toBe("https://example.com");
  expect(breadcrumbOf("not a url")).toEqual({ origin: "not a url", segments: [] });
});

test("only http(s) URLs name a host", () => {
  expect(hostOf("https://Example.COM/pricing")).toBe("example.com");
  expect(hostOf("example.com")).toBe("example.com");
  expect(hostOf("javascript:alert(1)")).toBeNull();
  expect(hostOf("mailto:someone@example.com")).toBeNull();
  expect(hostOf("example.com:8080/x")).toBe("example.com");
  expect(hostOf("")).toBeNull();
});

test("the site icon comes from the app's own origin, by host", () => {
  expect(siteIconSrc("bot 1", "https://Example.com/pricing?x=1")).toBe(
    "/site-icon/bot%201/example.com",
  );
  expect(siteIconSrc("bot", "javascript:alert(1)")).toBeUndefined();
});

test("the monogram is the name's first letter or digit", () => {
  expect(monogramOf("plumeAI")).toBe("P");
  expect(monogramOf("@morrow")).toBe("M");
  expect(monogramOf("7shifts")).toBe("7");
  expect(monogramOf("")).toBe("");
});

test("characters count as a reader counts them", () => {
  expect(charCount("  Pricing  plans ")).toBe(13);
  expect(charCount("Café 🙂")).toBe(6);
});

test("a meter is ok to its limit, a warning within 10% over, and over beyond", () => {
  expect(meterState(SERP_TITLE_LIMIT, SERP_TITLE_LIMIT)).toBe("ok");
  expect(meterState(61, SERP_TITLE_LIMIT)).toBe("warn");
  expect(meterState(66, SERP_TITLE_LIMIT)).toBe("warn");
  expect(meterState(67, SERP_TITLE_LIMIT)).toBe("over");
  expect(meterState(176, SERP_DESCRIPTION_LIMIT)).toBe("warn");
  expect(meterState(177, SERP_DESCRIPTION_LIMIT)).toBe("over");
});

const FAQ = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: [
    { "@type": "Question", name: "  Is WAEC practice free? ", acceptedAnswer: { text: "Yes." } },
    { "@type": "Question", name: "Which exams are covered?" },
    { "@type": "Question" },
    { "@type": "Question", name: "Can I practise offline?" },
    { "@type": "Question", name: "Is there a mobile app?" },
  ],
};

test("an FAQPage yields its questions' names, bare or in a script wrapper", () => {
  const questions = [
    "Is WAEC practice free?",
    "Which exams are covered?",
    "Can I practise offline?",
    "Is there a mobile app?",
  ];
  expect(richResultOf(JSON.stringify(FAQ))).toEqual({ type: "FAQPage", questions });
  expect(
    richResultOf(`<script type="application/ld+json">\n${JSON.stringify(FAQ, null, 2)}\n</script>`),
  ).toEqual({ type: "FAQPage", questions });
  expect(
    richResultOf(`<SCRIPT type='application/ld+json'>${JSON.stringify(FAQ)}</SCRIPT>`),
  ).toEqual({ type: "FAQPage", questions });
  expect(richResultOf(`\`\`\`json\n${JSON.stringify(FAQ)}\n\`\`\``)?.questions).toHaveLength(4);
  // In a graph, or as one of several types.
  expect(richResultOf(JSON.stringify({ "@graph": [{ "@type": "WebSite" }, FAQ] }))?.type).toBe(
    "FAQPage",
  );
  expect(
    richResultOf(JSON.stringify({ ...FAQ, "@type": ["WebPage", "https://schema.org/FAQPage"] }))
      ?.questions,
  ).toHaveLength(4);
  // A single question as an object.
  expect(
    richResultOf(JSON.stringify({ "@type": "FAQPage", mainEntity: { name: "Only one?" } })),
  ).toEqual({ type: "FAQPage", questions: ["Only one?"] });
});

test("other schema types name themselves; anything unparseable adds nothing", () => {
  expect(richResultOf('{"@context":"https://schema.org","@type":"Product","name":"X"}')).toEqual({
    type: "Product",
    questions: [],
  });
  expect(richResultOf('[{"@type":"schema:Organization"}]')).toEqual({
    type: "Organization",
    questions: [],
  });
  expect(richResultOf("{ not json")).toBeNull();
  expect(richResultOf('{"name":"untyped"}')).toBeNull();
  expect(richResultOf("")).toBeNull();
  expect(richResultOf("42")).toBeNull();
  expect(richResultOf('<script type="text/javascript">{"@type":"FAQPage"}</script>')).toBeNull();
  expect(richResultOf('<script type="application/ld+json">{"@type":')).toBeNull();
});
