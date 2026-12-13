import { describe, expect, it } from "vitest";
import { applySpokenCallFixes } from "./call-meaning-fixes";

describe("applySpokenCallFixes", () => {
  it("keeps um when the speaker said it", () => {
    expect(applySpokenCallFixes("Um, I need to call a patient.", "أم، أحتاج إلى الاتصال بمريض.")).toBe(
      "أم، أحتاج إلى الاتصال بمريض.",
    );
  });

  it("writes Oh as أوه, not as a hesitation", () => {
    expect(applySpokenCallFixes("Oh, okay.", "آه، حسنًا.")).toBe("أوه، حسنًا.");
  });

  it("does not invent a hesitation when nothing was said", () => {
    expect(applySpokenCallFixes("Thank you.", "آه، شكرًا لك.")).toBe("شكرًا لك.");
  });

  it("keeps أم when it means or", () => {
    expect(applySpokenCallFixes("Yes or no. I don't know.", "نعم أم لا. لا أعرف.")).toBe(
      "نعم أم لا. لا أعرف.",
    );
  });

  it("turns a denture called a socket back into a denture", () => {
    const out = applySpokenCallFixes("بدي يحطوا لي أطقم.", "I want them to put in sockets.");
    expect(out).toMatch(/dentures/i);
    expect(out).not.toMatch(/socket/i);
  });

  it("does not call breakfast a break", () => {
    expect(applySpokenCallFixes("ما فطراتش.", "It didn't break.")).toBe(
      "she didn't eat breakfast.",
    );
  });

  it("does not call a dental nerve sweat", () => {
    expect(
      applySpokenCallFixes("خصو يقتلو العرق. السنة كتنشى.", "They have to kill the sweat."),
    ).toBe("They have to kill the nerve.");
  });

  it("does not turn a greeting into you're welcome", () => {
    expect(applySpokenCallFixes("أهلا وسهلا.", "You're welcome.")).toBe("Hello.");
  });

  it("does not turn a bill that arrived at home into a bill for the house", () => {
    expect(
      applySpokenCallFixes("وصلني الفاتورة على البيت.", "I received the bill for the house."),
    ).toBe("I received the bill that arrived at home.");
  });

  it("does not turn a greeting and a name into rosy eyes", () => {
    expect(applySpokenCallFixes("هلا ورده.", "My eyes are bright and rosy.")).toBe("Hello.");
  });
});
