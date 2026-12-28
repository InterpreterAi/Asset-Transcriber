import { Router } from "express";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { requireAuth } from "../middlewares/requireAuth.js";
import { requireJsonObjectBody } from "../middlewares/aiRequestValidation.js";
import { planUsesTrialSonioxX } from "../lib/usage.js";
import {
  isWorkspaceLanguageCode,
  normalizeWorkspaceLanguageCode,
} from "../lib/workspace-languages.js";
import {
  polishSonioxXTranslation,
  shouldPolishSonioxXLine,
  type SonioxXPolishGlossaryPair,
} from "../lib/soniox-x-polish.js";

const router = Router();
router.use(requireJsonObjectBody);

router.post("/polish", requireAuth, async (req, res) => {
  const userId = req.session.userId!;
  const [user] = await db
    .select({ planType: usersTable.planType })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  if (!user || !planUsesTrialSonioxX(user.planType)) {
    res.status(403).json({ error: "Soniox X only" });
    return;
  }

  const body = req.body as {
    original?: unknown;
    draft?: unknown;
    sourceLang?: unknown;
    targetLang?: unknown;
    glossary?: unknown;
  };
  const original = typeof body.original === "string" ? body.original.trim() : "";
  const draft = typeof body.draft === "string" ? body.draft.trim() : "";
  const sourceRaw = typeof body.sourceLang === "string" ? body.sourceLang : "";
  const targetRaw = typeof body.targetLang === "string" ? body.targetLang : "";
  if (!original || !isWorkspaceLanguageCode(sourceRaw) || !isWorkspaceLanguageCode(targetRaw)) {
    res.status(400).json({ error: "original, sourceLang, and targetLang are required" });
    return;
  }
  const sourceLang = normalizeWorkspaceLanguageCode(sourceRaw);
  const targetLang = normalizeWorkspaceLanguageCode(targetRaw);
  if (sourceLang === targetLang) {
    res.status(400).json({ error: "sourceLang and targetLang must differ" });
    return;
  }
  if (!shouldPolishSonioxXLine(original)) {
    res.json({ translation: null });
    return;
  }

  const glossary: SonioxXPolishGlossaryPair[] = [];
  if (Array.isArray(body.glossary)) {
    for (const item of body.glossary.slice(0, 12)) {
      if (!item || typeof item !== "object") continue;
      const source = "source" in item && typeof item.source === "string" ? item.source.trim() : "";
      const target = "target" in item && typeof item.target === "string" ? item.target.trim() : "";
      if (source.length >= 2 && target.length >= 1) glossary.push({ source, target });
    }
  }

  try {
    const translation = await polishSonioxXTranslation({
      original,
      draft,
      sourceLang,
      targetLang,
      glossary,
    });
    res.json({ translation });
  } catch (err) {
    req.log.warn({ err }, "Soniox X polish failed");
    res.status(502).json({ error: "Polish unavailable", translation: null });
  }
});

export default router;
