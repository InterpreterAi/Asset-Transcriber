import type { GlossaryTerm } from "./interpreter-glossary";
import { sonioxXLooksLikeRepeatLoop, type SonioxXRow } from "./rows-from-tokens";

export function sonioxXPolishKey(row: SonioxXRow, index: number): string {
  return `${index}|${row.speaker ?? ""}|${row.origFinal.trim()}`;
}

export function sonioxXPolishTargetLang(
  origLang: string | undefined,
  langA: string,
  langB: string,
): { sourceLang: string; targetLang: string } {
  const orig = (origLang ?? "").split("-")[0]?.toLowerCase() ?? "";
  const a = langA.split("-")[0]?.toLowerCase() || langA;
  const b = langB.split("-")[0]?.toLowerCase() || langB;
  if (orig && orig === a) return { sourceLang: a, targetLang: b };
  if (orig && orig === b) return { sourceLang: b, targetLang: a };
  return { sourceLang: a, targetLang: b };
}

export function glossaryForPolishLine(
  original: string,
  pairs: readonly GlossaryTerm[],
): GlossaryTerm[] {
  const hay = original.toLowerCase();
  const out: GlossaryTerm[] = [];
  for (const pair of pairs) {
    const source = pair.source.trim();
    if (source.length < 2) continue;
    if (!hay.includes(source.toLowerCase())) continue;
    out.push({ source, target: pair.target });
    if (out.length >= 12) break;
  }
  return out;
}

export function shouldRequestSonioxXPolish(original: string): boolean {
  const text = original.trim();
  if (text.length < 8) return false;
  if (sonioxXLooksLikeRepeatLoop(text)) return false;
  return text.split(/\s+/u).filter(Boolean).length >= 3;
}
