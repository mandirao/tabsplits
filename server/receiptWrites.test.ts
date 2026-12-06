import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import * as schema from "../shared/schema";
import { receipts, receiptItems, receiptPeople, payments, people, users } from "../shared/schema";
import { deleteReceiptCascade, mergeDiners, resolveSelfPerson, removeDinerFromReceipt, removeSavedDiner, replaceReceiptContents, replaceReceiptContentsSchema } from "./receiptWrites";
import { getPersonTotals } from "../shared/splitMath";

// In-memory Postgres (WASM) — never touches the hosted database.
const client = new PGlite();
const db = drizzle(client, { schema });

const DDL = `
  CREATE TABLE users (id varchar PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL UNIQUE,
    password_hash text NOT NULL, name text NOT NULL, created_at timestamp NOT NULL DEFAULT now(),
    reset_token varchar, reset_token_expiry timestamp, self_person_id varchar);
  CREATE TABLE receipts (id varchar PRIMARY KEY DEFAULT gen_random_uuid(), user_id varchar REFERENCES users(id),
    restaurant_name text, date timestamp NOT NULL DEFAULT now(), subtotal numeric(10,2) NOT NULL,
    tax numeric(10,2) NOT NULL, tip numeric(10,2) NOT NULL, total numeric(10,2) NOT NULL, image_url text,
    fees numeric(10,2) NOT NULL DEFAULT 0, fee_label text,
    share_token varchar UNIQUE, paid_by_id varchar, dining_format text,
    wizard_step integer, wizard_completed_at timestamp);
  CREATE TABLE receipt_items (id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
    receipt_id varchar NOT NULL REFERENCES receipts(id), name text NOT NULL, quantity integer NOT NULL DEFAULT 1,
    price numeric(10,2) NOT NULL, assigned_to jsonb DEFAULT '[]', assigned_quantities jsonb DEFAULT '{}', category text,
    shared boolean NOT NULL DEFAULT false);
  CREATE TABLE people (id varchar PRIMARY KEY DEFAULT gen_random_uuid(), user_id varchar REFERENCES users(id),
    name text NOT NULL, phone text, email text, venmo_username text, is_regular integer NOT NULL DEFAULT 0,
    archived_at timestamp);
  CREATE TABLE receipt_people (id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
    receipt_id varchar NOT NULL REFERENCES receipts(id), person_id varchar NOT NULL REFERENCES people(id),
    paid_back_at timestamp);
  CREATE TABLE payments (id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
    receipt_id varchar NOT NULL REFERENCES receipts(id), person_id varchar NOT NULL REFERENCES people(id),
    amount numeric(10,2) NOT NULL, created_at timestamp NOT NULL DEFAULT now());
`;

let ownerId: string;
let otherUserId: string;
let receiptId: string;
let personId: string;

beforeEach(async () => {
  await client.exec(`DROP TABLE IF EXISTS payments, receipt_people, people, receipt_items, receipts, users CASCADE;`);
  await client.exec(DDL);
  [{ id: ownerId }, { id: otherUserId }] = await db.insert(users).values([
    { email: "owner@example.com", passwordHash: "x", name: "Owner" },
    { email: "other@example.com", passwordHash: "x", name: "Other" },
  ]).returning();
  [{ id: receiptId }] = await db.insert(receipts).values({
    userId: ownerId, restaurantName: "Original Bistro", subtotal: "30.00", tax: "3.00", tip: "6.00", total: "39.00",
  }).returning();
  [{ id: personId }] = await db.insert(people).values({ userId: ownerId, name: "Diner" }).returning();
  await db.insert(receiptPeople).values({ receiptId, personId });
  await db.insert(receiptItems).values([
    { receiptId, name: "Tacos", quantity: 1, price: "10.00", assignedTo: [personId] },
    { receiptId, name: "Burrito", quantity: 1, price: "20.00", assignedTo: [personId] },
  ]);
  await db.insert(payments).values({ receiptId, personId, amount: "39.00" });
});

async function snapshot() {
  const [receipt] = await db.select().from(receipts).where(eq(receipts.id, receiptId));
  const items = await db.select().from(receiptItems).where(eq(receiptItems.receiptId, receiptId));
  return { receipt, items: items.map(i => ({ name: i.name, price: i.price, assignedTo: i.assignedTo })).sort((a, b) => a.name.localeCompare(b.name)) };
}

test("re-scan replaces totals and items together", async () => {
  const result = await replaceReceiptContents(db, receiptId, ownerId, {
    receipt: { restaurantName: "Rescanned Bistro", subtotal: "42.50", tax: "4.25", tip: "8.50", total: "55.25" },
    items: [
      { name: "Tacos", quantity: 2, price: "20.00" },
      { name: "Burrito", quantity: 1, price: "20.00" },
      { name: "Horchata", quantity: 1, price: "2.50" },
    ],
  });
  assert.equal(result.items.length, 3);
  const after = await snapshot();
  assert.equal(after.receipt.restaurantName, "Rescanned Bistro");
  assert.equal(after.receipt.subtotal, "42.50");
  assert.deepEqual(after.items.map(i => i.name), ["Burrito", "Horchata", "Tacos"]);
  // Replacement items start unassigned; diners on the receipt are kept.
  assert.ok(after.items.every(i => (i.assignedTo as string[]).length === 0));
  assert.equal((await db.select().from(receiptPeople).where(eq(receiptPeople.receiptId, receiptId))).length, 1);
});

test("a failure partway through a re-scan leaves the original receipt intact", async () => {
  const before = await snapshot();
  await assert.rejects(replaceReceiptContents(db, receiptId, ownerId, {
    receipt: { subtotal: "99.00", total: "99.00" },
    items: [
      { name: "Fine", quantity: 1, price: "10.00" },
      // Overflows numeric(10,2): fails in the database *after* the totals update
      // and the delete have already run inside the transaction.
      { name: "Boom", quantity: 1, price: "123456789012.00" },
    ],
  }));
  assert.deepEqual(await snapshot(), before);
});

test("re-scan is scoped to the receipt owner", async () => {
  const before = await snapshot();
  await assert.rejects(
    replaceReceiptContents(db, receiptId, otherUserId, { receipt: { subtotal: "1.00" }, items: [{ name: "X", quantity: 1, price: "1.00" }] }),
    /Receipt not found/,
  );
  await assert.rejects(
    replaceReceiptContents(db, receiptId, otherUserId, { receipt: {}, items: [{ name: "X", quantity: 1, price: "1.00" }] }),
    /Receipt not found/,
  );
  assert.deepEqual(await snapshot(), before);
});

test("re-scan input is validated before anything is written", () => {
  const ok = { receipt: { subtotal: "10.00" }, items: [{ name: "Tacos", quantity: 1, price: "10.00" }] };
  assert.equal(replaceReceiptContentsSchema.safeParse(ok).success, true);
  for (const bad of [
    { ...ok, items: [] },
    { ...ok, items: [{ name: "Comp", quantity: 1, price: "-5.00" }] },
    { ...ok, items: [{ name: "", quantity: 1, price: "1.00" }] },
    { ...ok, items: [{ name: "X", quantity: 0, price: "1.00" }] },
    { ...ok, receipt: { subtotal: "abc" } },
    { ...ok, receipt: { userId: "someone-else" } },
  ]) {
    assert.equal(replaceReceiptContentsSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

test("deleting a receipt removes it and all dependent rows", async () => {
  await deleteReceiptCascade(db, receiptId);
  assert.equal((await db.select().from(receipts).where(eq(receipts.id, receiptId))).length, 0);
  assert.equal((await db.select().from(receiptItems).where(eq(receiptItems.receiptId, receiptId))).length, 0);
  assert.equal((await db.select().from(receiptPeople).where(eq(receiptPeople.receiptId, receiptId))).length, 0);
  assert.equal((await db.select().from(payments).where(eq(payments.receiptId, receiptId))).length, 0);
  // The person (organizer's contact) is not deleted.
  assert.equal((await db.select().from(people).where(eq(people.id, personId))).length, 1);
});

test("receipt deletion is all-or-nothing", async () => {
  // Another table referencing the receipt makes the final DELETE fail after the
  // earlier deletes already ran; the transaction must undo them.
  await client.exec(`CREATE TABLE blocker (receipt_id varchar REFERENCES receipts(id));`);
  await client.query(`INSERT INTO blocker VALUES ($1)`, [receiptId]);
  const before = await snapshot();
  await assert.rejects(deleteReceiptCascade(db, receiptId));
  assert.deepEqual(await snapshot(), before);
  assert.equal((await db.select().from(payments).where(eq(payments.receiptId, receiptId))).length, 1);
  assert.equal((await db.select().from(receiptPeople).where(eq(receiptPeople.receiptId, receiptId))).length, 1);
  await client.exec(`DROP TABLE blocker;`);
});

test("removing a diner unassigns their items and keeps shared items with the others", async () => {
  const [{ id: friendId }] = await db.insert(people).values({ userId: ownerId, name: "Friend" }).returning();
  await db.insert(receiptPeople).values({ receiptId, personId: friendId });
  await db.insert(receiptItems).values({
    receiptId, name: "Nachos", quantity: 2, price: "12.00",
    assignedTo: [personId, friendId], assignedQuantities: { [personId]: 1, [friendId]: 1 },
  });
  await db.update(receipts).set({ paidById: personId }).where(eq(receipts.id, receiptId));

  await removeDinerFromReceipt(db, receiptId, personId);

  const items = await db.select().from(receiptItems).where(eq(receiptItems.receiptId, receiptId));
  const byName = Object.fromEntries(items.map(i => [i.name, i]));
  assert.deepEqual(byName.Tacos.assignedTo, []);
  assert.deepEqual(byName.Burrito.assignedTo, []);
  assert.deepEqual(byName.Nachos.assignedTo, [friendId]);
  assert.deepEqual(byName.Nachos.assignedQuantities, { [friendId]: 1 });
  const onTab = await db.select().from(receiptPeople).where(eq(receiptPeople.receiptId, receiptId));
  assert.deepEqual(onTab.map(r => r.personId), [friendId]);
  const [receipt] = await db.select().from(receipts).where(eq(receipts.id, receiptId));
  assert.equal(receipt.paidById, null);
  assert.equal((await db.select().from(payments).where(eq(payments.receiptId, receiptId))).length, 0);
  // The saved diner themselves is kept, just not on this tab.
  assert.equal((await db.select().from(people).where(eq(people.id, personId))).length, 1);
});

test("removing a saved diner archives them if they're on a past tab, deletes them otherwise", async () => {
  const [{ id: neverId }] = await db.insert(people).values({ userId: ownerId, name: "Never" }).returning();
  assert.equal(await removeSavedDiner(db, neverId), "deleted");
  assert.equal((await db.select().from(people).where(eq(people.id, neverId))).length, 0);

  assert.equal(await removeSavedDiner(db, personId), "archived");
  const [kept] = await db.select().from(people).where(eq(people.id, personId));
  assert.ok(kept.archivedAt);
  // The past tab is untouched.
  assert.equal((await db.select().from(receiptPeople).where(eq(receiptPeople.personId, personId))).length, 1);
});

test("merging duplicate diners moves their tabs and keeps every total the same", async () => {
  const [{ id: dupId }] = await db.insert(people).values({ userId: ownerId, name: "Dup", phone: "555-0100" }).returning();
  const [{ id: friendId }] = await db.insert(people).values({ userId: ownerId, name: "Friend" }).returning();
  // A second tab where only the duplicate came, and shared items on the first.
  const [{ id: r2 }] = await db.insert(receipts).values({
    userId: ownerId, subtotal: "8.00", tax: "0", tip: "0", total: "8.00", paidById: dupId,
  }).returning();
  await db.insert(receiptPeople).values([{ receiptId, personId: dupId }, { receiptId, personId: friendId }, { receiptId: r2, personId: dupId }]);
  await db.insert(receiptItems).values([
    { receiptId, name: "Pitcher", quantity: 1, price: "30.00", assignedTo: [personId, dupId, friendId] },
    { receiptId, name: "Fries", quantity: 3, price: "9.00", assignedTo: [dupId, friendId], assignedQuantities: { [dupId]: 2, [friendId]: 1 } },
    { receiptId: r2, name: "Coffee", quantity: 1, price: "8.00", assignedTo: [dupId] },
  ]);
  const totals = async (rid: string) => {
    const items = await db.select().from(receiptItems).where(eq(receiptItems.receiptId, rid));
    return getPersonTotals(items.map(i => ({ ...i, assignedTo: i.assignedTo ?? [], assignedQuantities: i.assignedQuantities ?? {} })) as any,
      { subtotal: 0, tax: 0, tip: 0, fees: 0 });
  };
  const before = await totals(receiptId);

  await mergeDiners(db, ownerId, dupId, personId);

  const after = await totals(receiptId);
  assert.equal(after.get(personId)!.subtotal, before.get(personId)!.subtotal + before.get(dupId)!.subtotal);
  assert.equal(after.get(friendId)!.subtotal, before.get(friendId)!.subtotal);
  assert.equal(after.get(dupId), undefined);
  assert.equal((await db.select().from(receiptPeople).where(eq(receiptPeople.receiptId, receiptId))).length, 2);
  assert.deepEqual((await db.select().from(receiptPeople).where(eq(receiptPeople.receiptId, r2))).map(r => r.personId), [personId]);
  const [r2Row] = await db.select().from(receipts).where(eq(receipts.id, r2));
  assert.equal(r2Row.paidById, personId);
  const [kept] = await db.select().from(people).where(eq(people.id, personId));
  assert.equal(kept.phone, "555-0100");
  assert.equal((await db.select().from(people).where(eq(people.id, dupId))).length, 0);
});

test("merging is limited to the user's own diners", async () => {
  const [{ id: strangerId }] = await db.insert(people).values({ userId: otherUserId, name: "Stranger" }).returning();
  await assert.rejects(mergeDiners(db, ownerId, strangerId, personId), /not found/);
  await assert.rejects(mergeDiners(db, ownerId, personId, personId), /themselves/);
});

test("your own diner: linked once by name, then kept through renames", async () => {
  const [mine] = await db.insert(people).values({ userId: ownerId, name: "owner " }).returning();
  const first = await resolveSelfPerson(db, ownerId);
  assert.equal(first.id, mine.id);
  await db.update(people).set({ name: "Owner O'Brien" }).where(eq(people.id, mine.id));
  assert.equal((await resolveSelfPerson(db, ownerId)).id, mine.id);
});

test("your own diner is created when there's no match, and restored if archived", async () => {
  const created = await resolveSelfPerson(db, otherUserId);
  assert.equal(created.name, "Other");
  assert.equal(created.userId, otherUserId);
  await db.update(people).set({ archivedAt: new Date() }).where(eq(people.id, created.id));
  const again = await resolveSelfPerson(db, otherUserId);
  assert.equal(again.id, created.id);
  assert.equal(again.archivedAt, null);
});

test("merging away your own diner moves the account's link", async () => {
  const self = await resolveSelfPerson(db, ownerId);
  await mergeDiners(db, ownerId, self.id, personId);
  assert.equal((await resolveSelfPerson(db, ownerId)).id, personId);
});
