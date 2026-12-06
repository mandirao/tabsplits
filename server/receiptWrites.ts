import { and, eq, inArray } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import * as schema from "../shared/schema";
import { receipts, receiptItems, receiptPeople, payments, people, users, numericStringSchema, type Person, type Receipt, type ReceiptItem } from "../shared/schema";

// Multi-statement receipt writes that must succeed or fail as a unit. They take
// the database handle as a parameter (rather than importing ./db) so tests can
// run them against an in-memory Postgres — see server/receiptWrites.test.ts.

type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

export const replaceReceiptContentsSchema = z.object({
  receipt: z.object({
    restaurantName: z.string().trim().min(1).max(200).optional(),
    subtotal: numericStringSchema.optional(),
    tax: numericStringSchema.optional(),
    tip: numericStringSchema.optional(),
    total: numericStringSchema.optional(),
    fees: numericStringSchema.optional(),
    feeLabel: z.string().trim().max(200).nullable().optional(),
  }).strict(),
  items: z.array(z.object({
    name: z.string().trim().min(1).max(200),
    quantity: z.number().int().positive().max(999),
    price: numericStringSchema,
  }).strict()).min(1, "No items detected in the image").max(200),
}).strict();

export type ReplaceReceiptContents = z.infer<typeof replaceReceiptContentsSchema>;

/**
 * Replaces a receipt's totals and its entire item list in one transaction
 * (used by re-scan). Replacement items start unassigned — the old item ids no
 * longer exist, so prior assignments can't carry over. Diners already added to
 * the receipt are kept. If anything fails, the original receipt is untouched.
 */
export async function replaceReceiptContents(
  database: Database,
  receiptId: string,
  userId: string,
  data: ReplaceReceiptContents,
): Promise<{ receipt: Receipt; items: ReceiptItem[] }> {
  return database.transaction(async tx => {
    const ownedReceipt = and(eq(receipts.id, receiptId), eq(receipts.userId, userId));
    const [receipt] = Object.keys(data.receipt).length > 0
      ? await tx.update(receipts).set(data.receipt).where(ownedReceipt).returning()
      : await tx.select().from(receipts).where(ownedReceipt);
    if (!receipt) throw new Error("Receipt not found");

    await tx.delete(receiptItems).where(eq(receiptItems.receiptId, receiptId));
    const items = await tx
      .insert(receiptItems)
      .values(data.items.map(item => ({ ...item, receiptId })))
      .returning();
    return { receipt, items };
  });
}

/** Deletes a receipt and every row that depends on it, all-or-nothing. */
export async function deleteReceiptCascade(database: Database, receiptId: string): Promise<void> {
  await database.transaction(async tx => {
    await tx.delete(payments).where(eq(payments.receiptId, receiptId));
    await tx.delete(receiptPeople).where(eq(receiptPeople.receiptId, receiptId));
    await tx.delete(receiptItems).where(eq(receiptItems.receiptId, receiptId));
    await tx.delete(receipts).where(eq(receipts.id, receiptId));
  });
}

/**
 * Takes a diner off a receipt, all-or-nothing. Items only they had go back to
 * unassigned (the review step's bill check flags them); items they shared stay
 * with the others, split among whoever is left. If they were marked as the
 * payer, that is cleared, and any payments of theirs on this receipt go too.
 */
export async function removeDinerFromReceipt(database: Database, receiptId: string, personId: string): Promise<void> {
  await database.transaction(async tx => {
    const items = await tx.select().from(receiptItems).where(eq(receiptItems.receiptId, receiptId));
    for (const item of items) {
      const assignedTo = (item.assignedTo as string[] | null) ?? [];
      const qtys = (item.assignedQuantities as Record<string, number> | null) ?? {};
      if (!assignedTo.includes(personId) && !(personId in qtys)) continue;
      const { [personId]: _removed, ...remainingQtys } = qtys;
      await tx.update(receiptItems)
        .set({ assignedTo: assignedTo.filter(id => id !== personId), assignedQuantities: remainingQtys })
        .where(eq(receiptItems.id, item.id));
    }
    await tx.update(receipts).set({ paidById: null })
      .where(and(eq(receipts.id, receiptId), eq(receipts.paidById, personId)));
    await tx.delete(payments).where(and(eq(payments.receiptId, receiptId), eq(payments.personId, personId)));
    await tx.delete(receiptPeople).where(and(eq(receiptPeople.receiptId, receiptId), eq(receiptPeople.personId, personId)));
  });
}

/**
 * Removes a saved diner from the user's list. Someone who was never on a tab
 * is deleted outright; someone on past tabs is archived instead, so those tabs
 * (and what everyone owed on them) stay exactly as they were.
 */
export async function removeSavedDiner(database: Database, personId: string): Promise<"deleted" | "archived"> {
  return database.transaction(async tx => {
    const [onTab] = await tx.select({ id: receiptPeople.id }).from(receiptPeople)
      .where(eq(receiptPeople.personId, personId)).limit(1);
    const [paid] = await tx.select({ id: payments.id }).from(payments)
      .where(eq(payments.personId, personId)).limit(1);
    const [payer] = await tx.select({ id: receipts.id }).from(receipts)
      .where(eq(receipts.paidById, personId)).limit(1);
    if (onTab || paid || payer) {
      await tx.update(people).set({ archivedAt: new Date() }).where(eq(people.id, personId));
      return "archived";
    }
    await tx.delete(people).where(eq(people.id, personId));
    return "deleted";
  });
}

/**
 * Folds a duplicate diner into another of the same user's diners, all-or-nothing:
 * every tab, item assignment, payment and "paid by" moves to `intoId`, contact
 * details fill in where `intoId` has none, and the duplicate is deleted.
 */
export async function mergeDiners(database: Database, userId: string, fromId: string, intoId: string): Promise<void> {
  if (fromId === intoId) throw new Error("Can't merge a diner into themselves");
  await database.transaction(async tx => {
    const both = await tx.select().from(people)
      .where(and(eq(people.userId, userId), inArray(people.id, [fromId, intoId])));
    const from = both.find(p => p.id === fromId);
    const into = both.find(p => p.id === intoId);
    if (!from || !into) throw new Error("Person not found");

    const userReceiptIds = (await tx.select({ id: receipts.id }).from(receipts).where(eq(receipts.userId, userId))).map(r => r.id);

    if (userReceiptIds.length > 0) {
      // Tabs: move the duplicate's seat, or drop it where both were on the tab.
      const rows = await tx.select().from(receiptPeople)
        .where(and(inArray(receiptPeople.receiptId, userReceiptIds), inArray(receiptPeople.personId, [fromId, intoId])));
      const intoReceipts = new Set(rows.filter(r => r.personId === intoId).map(r => r.receiptId));
      for (const row of rows.filter(r => r.personId === fromId)) {
        if (intoReceipts.has(row.receiptId)) await tx.delete(receiptPeople).where(eq(receiptPeople.id, row.id));
        else await tx.update(receiptPeople).set({ personId: intoId }).where(eq(receiptPeople.id, row.id));
      }

      // Items: swap the id; where both shared an item, their shares add up.
      const items = await tx.select().from(receiptItems).where(inArray(receiptItems.receiptId, userReceiptIds));
      for (const item of items) {
        const assignedTo = (item.assignedTo as string[] | null) ?? [];
        const qtys = { ...((item.assignedQuantities as Record<string, number> | null) ?? {}) };
        if (!assignedTo.includes(fromId) && !(fromId in qtys)) continue;
        // Same weights as splitMath: with custom shares a missing entry counts as 1,
        // without them everyone counts 1. Both on the item → their weights add up.
        const custom = assignedTo.some(id => (qtys[id] ?? 0) > 0);
        const weight = (id: string) => (custom ? (qtys[id] ?? 1) : 1);
        if (assignedTo.includes(fromId) && assignedTo.includes(intoId)) {
          qtys[intoId] = weight(intoId) + weight(fromId);
        } else if (fromId in qtys) {
          qtys[intoId] = qtys[fromId];
        }
        delete qtys[fromId];
        const merged = Array.from(new Set(assignedTo.map(id => (id === fromId ? intoId : id))));
        await tx.update(receiptItems).set({ assignedTo: merged, assignedQuantities: qtys }).where(eq(receiptItems.id, item.id));
      }

      await tx.update(payments).set({ personId: intoId })
        .where(and(inArray(payments.receiptId, userReceiptIds), eq(payments.personId, fromId)));
      await tx.update(receipts).set({ paidById: intoId })
        .where(and(inArray(receipts.id, userReceiptIds), eq(receipts.paidById, fromId)));
    }

    await tx.update(people).set({
      phone: into.phone ?? from.phone,
      email: into.email ?? from.email,
      venmoUsername: into.venmoUsername ?? from.venmoUsername,
      archivedAt: null,
    }).where(eq(people.id, intoId));
    // Merging away your own diner record moves the account's link with it.
    await tx.update(users).set({ selfPersonId: intoId }).where(and(eq(users.id, userId), eq(users.selfPersonId, fromId)));
    await tx.delete(people).where(eq(people.id, fromId));
  });
}

/**
 * The account holder's own diner record, linked to the account once so it
 * survives renames. First time (or if that record was deleted): a saved diner
 * with the account's name, else a new one. An archived one is restored, since
 * it's you.
 */
export async function resolveSelfPerson(database: Database, userId: string): Promise<Person> {
  return database.transaction(async tx => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId));
    if (!user) throw new Error("User not found");

    if (user.selfPersonId) {
      const [linked] = await tx.select().from(people)
        .where(and(eq(people.id, user.selfPersonId), eq(people.userId, userId)));
      if (linked) {
        if (!linked.archivedAt) return linked;
        const [restored] = await tx.update(people).set({ archivedAt: null }).where(eq(people.id, linked.id)).returning();
        return restored;
      }
    }

    const name = user.name.trim().toLowerCase();
    const mine = await tx.select().from(people).where(eq(people.userId, userId));
    const match = mine.find(p => !p.archivedAt && p.name.trim().toLowerCase() === name);
    const self = match ?? (await tx.insert(people).values({ userId, name: user.name.trim(), isRegular: 1 }).returning())[0];
    await tx.update(users).set({ selfPersonId: self.id }).where(eq(users.id, userId));
    return self;
  });
}
