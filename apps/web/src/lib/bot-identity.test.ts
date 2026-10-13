import { expect, test } from "vitest";
import { HEADER_NAME_LENGTH, headerName } from "./bot-identity";

test("the header shows five characters of a longer name, then an ellipsis", () => {
  expect(HEADER_NAME_LENGTH).toBe(5);
  expect(headerName("Johnathan Appleseed")).toBe("Johna…");
  expect(headerName("Field notes")).toBe("Field…");
});

test("a name of five characters or fewer shows whole", () => {
  for (const name of ["Hush", "Scout", "Jo", "A"]) expect(headerName(name)).toBe(name);
});

test("a cut never ends on a space or splits a character", () => {
  expect(headerName("Bob the builder")).toBe("Bob t…");
  expect(headerName("Ana  marie")).toBe("Ana…");
  // Emoji with modifiers and joined families count as one character each.
  expect(headerName("👩‍👩‍👧👍🏽ab😀xyz")).toBe("👩‍👩‍👧👍🏽ab😀…");
});
