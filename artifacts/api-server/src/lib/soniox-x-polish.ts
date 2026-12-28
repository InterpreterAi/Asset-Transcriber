/**
 * Soniox X only. One rewrite after a speaker finishes a turn.
 * The spoken original stays the source of truth. The Soniox draft is only a hint.
 */
import { openai } from "./openai-client.js";
import { isOpenAiConfigured } from "./ai-env.js";
import { workspaceLanguageLabel } from "./workspace-languages.js";

export type SonioxXPolishGlossaryPair = { source: string; target: string };

const MAX_ORIGINAL_CHARS = 800;
const MAX_DRAFT_CHARS = 800;
const MAX_GLOSSARY = 12;

function repeatedSentenceLoop(text: string): boolean {
  const chunks = text.split(/(?<=[.!?؟。！？])/u).map((chunk) => chunk.trim()).filter(Boolean);
  if (chunks.length < 3) return false;
  const keyOf = (chunk: string) =>
    chunk
      .replace(/['’]/gu, "")
      .toLowerCase()
      .replace(/[\p{P}\p{S}]+/gu, " ")
      .replace(/\s+/gu, " ")
      .trim();
  let run = 1;
  for (let i = 1; i < chunks.length; i++) {
    const prev = keyOf(chunks[i - 1] ?? "");
    const next = keyOf(chunks[i] ?? "");
    if (prev && prev === next) {
      run += 1;
      if (run >= 3) return true;
    } else {
      run = 1;
    }
  }
  return false;
}

export function shouldPolishSonioxXLine(original: string): boolean {
  const text = original.trim();
  if (text.length < 8) return false;
  if (repeatedSentenceLoop(text)) return false;
  const words = text.split(/\s+/u).filter(Boolean);
  return words.length >= 3;
}

export function sanitizeSonioxXPolish(original: string, raw: string): string | null {
  const text = raw.replace(/\s+/gu, " ").trim().replace(/^["“]|["”]$/gu, "");
  if (text.length < 2) return null;
  const sourceLen = Math.max(original.trim().length, 1);
  if (text.length > Math.max(80, sourceLen * 4)) return null;
  return text;
}

function glossaryLines(pairs: SonioxXPolishGlossaryPair[]): string {
  return pairs
    .slice(0, MAX_GLOSSARY)
    .map((pair) => `${pair.source.trim()} = ${pair.target.trim()}`)
    .filter((line) => line.length > 3)
    .join("\n");
}

export async function polishSonioxXTranslation(input: {
  original: string;
  draft: string;
  sourceLang: string;
  targetLang: string;
  glossary: SonioxXPolishGlossaryPair[];
}): Promise<string | null> {
  if (!isOpenAiConfigured()) return null;
  const original = input.original.trim().slice(0, MAX_ORIGINAL_CHARS);
  if (!shouldPolishSonioxXLine(original)) return null;
  const draft = input.draft.trim().slice(0, MAX_DRAFT_CHARS);
  const sourceName = workspaceLanguageLabel(input.sourceLang);
  const targetName = workspaceLanguageLabel(input.targetLang);
  const glossary = glossaryLines(input.glossary);

  const completion = await openai.chat.completions.create({
    model: "gpt-4o-mini",
    temperature: 0.1,
    max_tokens: 280,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content:
          "You rewrite one finished interpreter line. " +
          `Translate the spoken ${sourceName} into clear, natural ${targetName} that an interpreter can read aloud. ` +
          "Keep the full meaning. Do not add facts, names, doses, or explanations. Do not omit a spoken detail. " +
          "Prefer clear standard wording over a word-for-word copy. " +
          "If a glossary pair is listed and that source phrase is in the original, use the glossary wording exactly. " +
          "Return JSON only: {\"translation\":\"...\"}.",
      },
      {
        role: "user",
        content:
          `Original:\n${original}\n\n` +
          `Draft translation:\n${draft || "(none)"}\n\n` +
          `Glossary:\n${glossary || "(none)"}`,
      },
    ],
  });

  const raw = completion.choices[0]?.message?.content ?? "";
  let translation = "";
  try {
    const parsed = JSON.parse(raw) as { translation?: unknown };
    translation = typeof parsed.translation === "string" ? parsed.translation : "";
  } catch {
    return null;
  }
  return sanitizeSonioxXPolish(original, translation);
}
