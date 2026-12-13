/**
 * Translation column only. Originals are never rewritten.
 *
 * A hesitation (uh, um, hmm, mm) is kept only when that sound is in the
 * source utterance. "Oh" is not a hesitation. "أم" meaning "or" is not one either.
 * A few false friends from live calls are corrected only when the source
 * actually said the word that was mistranslated.
 */

const EN_HESITATION =
  /(?:^|[^A-Za-z])(?:uh+|um+|uhm+|hmm+|mhm|mmm+)(?=$|[^A-Za-z])/i;
const AR_HESITATION =
  /(?:^|[^\u0600-\u06FF])(?:آه|أاه|اممم+|مممم+)(?=$|[^\u0600-\u06FF])/;

export function sourceHasSpokenHesitation(source: string): boolean {
  return EN_HESITATION.test(source) || AR_HESITATION.test(source);
}

function tidy(text: string): string {
  return text
    .replace(/[،,]\s*[،,]/g, "،")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([،,.!?؟])/g, "$1")
    .replace(/^[،,.\s]+/u, "")
    .trim();
}

/** Drop or retarget آه / أم، / uh when the source never hesitated. */
function keepOnlySpokenHesitations(source: string, translation: string): string {
  if (sourceHasSpokenHesitation(source)) return translation;
  let t = translation;
  const oh = /\b(?:oh|ooh|aw)\b/i.test(source);
  const ouch = /\bouch\b/i.test(source);
  const yes = /\b(?:yes|yeah|yep|yup)\b/i.test(source);
  if (ouch && !oh) t = t.replace(/أ?آه/g, "آخ");
  else if (oh) t = t.replace(/أ?آه/g, "أوه");
  else if (yes && !/نعم|أجل/.test(t)) t = t.replace(/أ?آه/g, "نعم");
  else t = t.replace(/(?:^|\s)أ?آه[،,.]?(?=\s|$)/g, " ");
  // "Um," — not the conjunction أم (yes or no, أم أن).
  t = t.replace(/(?:^|(?<=[\s.!?؟]))أم[،,]\s*/g, "");
  t = t.replace(/\b(?:uh+|um+|uhm+|hmm+|mhm|mmm+)\b[،,.]?\s*/gi, "");
  t = t.replace(/(?:^|\s)(?:اممم+|مممم+)[،,.]?(?=\s|$)/g, " ");
  return tidy(t);
}

function fixFalseFriends(source: string, translation: string): string {
  let t = translation;
  if (/طقم/.test(source)) {
    t = t.replace(/\bsockets\b/gi, "dentures");
    t = t.replace(/\bsocket\b/gi, "denture");
  }
  if (/فطر/.test(source)) {
    t = t.replace(/\bit didn't break\b/gi, "she didn't eat breakfast");
    t = t.replace(/\bit did not break\b/gi, "she didn't eat breakfast");
    t = t.replace(/\bdidn't break\b/gi, "didn't eat breakfast");
    t = t.replace(/\bdid not break\b/gi, "did not eat breakfast");
  }
  if (/عرق/.test(source) && /سن|أسنان|ضرس|حريق|طقم/.test(source)) {
    t = t.replace(/\bsweat\b/gi, "nerve");
  }
  if (/أهلا?\s*و\s*سهلا|اهلا\s*و\s*سهلا/.test(source) && !/شكر/.test(source)) {
    t = t.replace(/\byou(?:'|’)re welcome\b/gi, "Hello");
    t = t.replace(/\byou are welcome\b/gi, "Hello");
  }
  if (/على البيت|للبيت|عالبيت/.test(source)) {
    t = t.replace(/\bthe bill for the house\b/gi, "the bill that arrived at home");
    t = t.replace(/\ba bill for the house\b/gi, "a bill that arrived at home");
    t = t.replace(/\bbill for the house\b/gi, "bill that arrived at home");
  }
  if (/هلا/.test(source) && /rosy|bright and rosy/i.test(t)) {
    t = t.replace(/my eyes are bright and rosy[.!]?\s*/gi, "Hello. ");
    t = t.replace(/bright and rosy,?\s*/gi, "");
  }
  return tidy(t);
}

/** Apply after the translation exists. Does not change the original line. */
export function applySpokenCallFixes(source: string, translation: string): string {
  if (!translation.trim()) return translation;
  return fixFalseFriends(source, keepOnlySpokenHesitations(source, translation));
}
