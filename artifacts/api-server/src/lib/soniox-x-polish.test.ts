import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sanitizeSonioxXPolish, shouldPolishSonioxXLine } from "./soniox-x-polish.js";

describe("Soniox X polish gate", () => {
  it("waits for a real sentence and skips a bare acknowledgement", () => {
    assert.equal(shouldPolishSonioxXLine("Okay."), false);
    assert.equal(shouldPolishSonioxXLine("Yes or no?"), true);
    assert.equal(shouldPolishSonioxXLine("The vaccine is tomorrow morning."), true);
  });

  it("rejects an empty or runaway rewrite", () => {
    assert.equal(sanitizeSonioxXPolish("The vaccine is tomorrow.", ""), null);
    assert.equal(
      sanitizeSonioxXPolish("Hi there friend.", "x".repeat(200)),
      null,
    );
    assert.equal(
      sanitizeSonioxXPolish("The vaccine is tomorrow.", "اللقاح غدًا."),
      "اللقاح غدًا.",
    );
  });
});
