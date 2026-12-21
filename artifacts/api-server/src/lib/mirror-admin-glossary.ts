/**
 * Keep one linked account's personal glossary matched to the admin glossary.
 * Rows are written onto that user's own glossary, so the words show in his
 * glossary and apply on his calls.
 */
import { db, usersTable } from "@workspace/db";
import { glossaryEntriesTable } from "@workspace/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { logger } from "./logger.js";

export const LINKED_ADMIN_GLOSSARY_EMAIL = "omarmorsy661@gmail.com";

type GlossaryMirrorRow = {
  term: string;
  translation: string;
  sourceLanguage: string | null;
  targetLanguage: string | null;
  enforceMode: string;
  priority: number;
};

async function linkedUserId(): Promise<number | null> {
  const [row] = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(sql`lower(${usersTable.email}) = ${LINKED_ADMIN_GLOSSARY_EMAIL}`)
    .limit(1);
  return row?.id ?? null;
}

async function upsertLinkedGlossaryRow(userId: number, row: GlossaryMirrorRow): Promise<void> {
  await db
    .insert(glossaryEntriesTable)
    .values({
      userId,
      term: row.term,
      translation: row.translation,
      sourceLanguage: row.sourceLanguage,
      targetLanguage: row.targetLanguage,
      enforceMode: row.enforceMode === "hint" ? "hint" : "strict",
      priority: row.priority,
    })
    .onConflictDoUpdate({
      target: [glossaryEntriesTable.userId, glossaryEntriesTable.term],
      set: {
        translation: row.translation,
        sourceLanguage: row.sourceLanguage,
        targetLanguage: row.targetLanguage,
        enforceMode: row.enforceMode === "hint" ? "hint" : "strict",
        priority: row.priority,
      },
    });
}

/** Copy one admin glossary row onto the linked account. */
export async function mirrorAdminGlossaryEntry(row: GlossaryMirrorRow): Promise<void> {
  const userId = await linkedUserId();
  if (userId == null) return;
  await upsertLinkedGlossaryRow(userId, row);
}

/** Remove the same term from the linked account after the admin deletes it. */
export async function removeMirroredAdminGlossaryTerm(term: string): Promise<void> {
  const userId = await linkedUserId();
  if (userId == null) return;
  await db
    .delete(glossaryEntriesTable)
    .where(and(eq(glossaryEntriesTable.userId, userId), eq(glossaryEntriesTable.term, term)));
}

/** Copy every current admin glossary row onto the linked account. */
export async function mirrorAllAdminGlossary(): Promise<number> {
  const userId = await linkedUserId();
  if (userId == null) return 0;

  const admins = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(eq(usersTable.isAdmin, true));
  if (admins.length === 0) return 0;

  let copied = 0;
  for (const admin of admins) {
    if (admin.id === userId) continue;
    const rows = await db
      .select({
        term: glossaryEntriesTable.term,
        translation: glossaryEntriesTable.translation,
        sourceLanguage: glossaryEntriesTable.sourceLanguage,
        targetLanguage: glossaryEntriesTable.targetLanguage,
        enforceMode: glossaryEntriesTable.enforceMode,
        priority: glossaryEntriesTable.priority,
      })
      .from(glossaryEntriesTable)
      .where(eq(glossaryEntriesTable.userId, admin.id));
    for (const row of rows) {
      await upsertLinkedGlossaryRow(userId, row);
      copied += 1;
    }
  }
  return copied;
}

export async function mirrorAllAdminGlossaryOnStartup(): Promise<void> {
  try {
    const copied = await mirrorAllAdminGlossary();
    logger.info({ copied }, "Admin glossary mirrored onto the linked account");
  } catch (err) {
    logger.error({ err }, "Admin glossary mirror failed");
  }
}
