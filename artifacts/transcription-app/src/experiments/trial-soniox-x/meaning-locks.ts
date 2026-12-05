/**
 * Trial · Soniox X only.
 *
 * Originals are never rewritten. The translation column is Soniox's own
 * wording, except two meaning collisions the model keeps getting backwards:
 * dialect sexual Arabic rendered as food ("تتناك" → "eat"), and "come"
 * (arrival) rendered as orgasm. No dialect-to-فصحى word swap.
 */

function endPunct(s: string): string {
  return s.match(/[\s.!?؟،؛]+$/u)?.[0] ?? "";
}

function withEndPunct(body: string, from: string): string {
  const punct = endPunct(from);
  return punct && !endPunct(body) ? `${body}${punct}` : body;
}

const SEXUAL_AR_RE = /تتناك|يتناك|اتناك|تنتاك|تنيك|ينيك|أنيك/;

function motionCome(original: string): boolean {
  return /\b(?:come|comes|coming|came)\b/i.test(original);
}

function sexualCum(original: string): boolean {
  return /\bcum(?:s|ming|med)?\b/i.test(original);
}

/** Arrival Arabic for "come", never the orgasm sense. Person follows the English subject. */
function arrivalArabic(original: string): string {
  if (/\b(?:i will come|i'll come|i am coming|i'm coming)\b/i.test(original)) return "سأأتي";
  if (/\b(?:we will come|we're coming|we are coming)\b/i.test(original)) return "سنأتي";
  if (/\b(?:she will come|she's coming|she is coming)\b/i.test(original)) return "ستأتي";
  if (/\b(?:he will come|he's coming|he is coming)\b/i.test(original)) return "سيأتي";
  if (/\b(?:they will come|they're coming|they are coming)\b/i.test(original)) return "سيأتون";
  if (/\b(?:you will come|you're coming|you are coming)\b/i.test(original)) return "ستأتي";
  if (/\bi came\b/i.test(original)) return "أتيت";
  if (/\bcome here\b/i.test(original)) return "تعال إلى هنا";
  if (/\bcome in\b/i.test(original)) return "ادخل";
  if (/\bcome back\b/i.test(original)) return "عد";
  if (/\bcoming\b/i.test(original)) return "قادم";
  if (/\bcame\b/i.test(original)) return "أتى";
  return "يأتي";
}

/**
 * "come" is arrival. "cum" is sexual. A bare "come" pin used to force النشوة
 * onto every "I will come".
 */
function lockComeVersusCum(original: string, translation: string): string {
  const sexual = sexualCum(original);
  const motion = motionCome(original);
  if (sexual && motion) return translation;
  if (motion && /النشوة/.test(translation)) {
    const arrival = arrivalArabic(original);
    if (translation.trim().split(/\s+/).length <= 6) return withEndPunct(arrival, translation);
    return translation
      .replace(/يصل إلى النشوة/g, arrival)
      .replace(/تصل إلى النشوة/g, arrival)
      .replace(/النشوة/g, arrival);
  }
  if (sexual && !/النشوة|المني/.test(translation) && original.trim().split(/\s+/).length <= 3) {
    if (/سأتي|سأأتي|سأحضر|سيأتي|ستأتي|قادم|يأتي|أتيت|أتى/.test(translation)) {
      return withEndPunct("النشوة", translation);
    }
  }
  return translation;
}

function lockSexualArabicToEnglish(original: string, translation: string): string {
  if (!SEXUAL_AR_RE.test(original)) return translation;
  if (!/\beat\b/i.test(translation)) return translation;
  return translation
    .replace(/\bwanted to eat\b/gi, "wanted to get fucked")
    .replace(/\bwants to eat\b/gi, "wants to get fucked")
    .replace(/\bgoing to eat\b/gi, "going to get fucked")
    .replace(/\bto eat\b/gi, "to get fucked");
}

/**
 * Fix two meaning collisions without touching the original column.
 * Safe on live and final rows. Does not rewrite dialect into فصحى.
 */
export function applyFaithfulMeaningFixes(original: string, translation: string): string {
  if (!original.trim() || !translation.trim()) return translation;
  const out = lockSexualArabicToEnglish(original, translation);
  return lockComeVersusCum(original, out);
}

/** One-way display pins: dialect/vulgar original → standard target. Never the reverse. */
export function meaningLockPinPairs(langA: string, langB: string): { source: string; target: string }[] {
  const a = (langA || "").split("-")[0]?.toLowerCase() ?? "";
  const b = (langB || "").split("-")[0]?.toLowerCase() ?? "";
  if (a !== "ar" && b !== "ar") return [];
  return [
    { source: "تتناك", target: "to get fucked" },
    { source: "يتناك", target: "to get fucked" },
    { source: "عايزة تتناك", target: "wanted to get fucked" },
    { source: "عايز تتناك", target: "wanted to get fucked" },
  ];
}
