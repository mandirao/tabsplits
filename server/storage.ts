import { 
  type Receipt, 
  type InsertReceipt, 
  type ReceiptItem,
  type InsertReceiptItem,
  type Person,
  type InsertPerson,
  type ReceiptPerson,
  type InsertReceiptPerson,
  type Payment,
  type InsertPayment,
  type User,
  receipts,
  receiptItems,
  people,
  receiptPeople,
  payments,
  users,
} from "../shared/schema";
import { getPersonTotals } from "../shared/splitMath";
import { rankDiners, type TabHistory } from "../shared/dinerRanking";
import { deleteReceiptCascade, mergeDiners, removeDinerFromReceipt, removeSavedDiner, replaceReceiptContents, resolveSelfPerson, type ReplaceReceiptContents } from "./receiptWrites";
import { db } from "./db";
import { eq, and, isNull, or, desc, sql } from "drizzle-orm";

export interface IStorage {
  // Auth / User operations
  createUser(email: string, passwordHash: string, name: string): Promise<User>;
  getUserByEmail(email: string): Promise<User | undefined>;
  getUserById(id: string): Promise<User | undefined>;
  setUserResetToken(userId: string, token: string, expiry: Date): Promise<void>;
  getUserByResetToken(token: string): Promise<User | undefined>;
  updateUserPassword(userId: string, passwordHash: string): Promise<void>;
  deleteUserSessions(userId: string): Promise<void>;

  // Receipt operations
  createReceipt(receipt: InsertReceipt): Promise<Receipt>;
  getReceipt(id: string): Promise<Receipt | undefined>;
  getAllReceipts(userId: string): Promise<Receipt[]>;
  updateReceipt(id: string, receipt: Partial<InsertReceipt>): Promise<Receipt>;
  deleteReceipt(id: string): Promise<void>;
  replaceReceiptContents(id: string, userId: string, data: ReplaceReceiptContents): Promise<{ receipt: Receipt; items: ReceiptItem[] }>;
  generateShareToken(id: string): Promise<Receipt | undefined>;
  getReceiptByShareToken(token: string): Promise<Receipt | undefined>;
  userHasReceiptWithImage(userId: string, imageUrl: string): Promise<boolean>;

  // Receipt Item operations
  createReceiptItem(item: InsertReceiptItem): Promise<ReceiptItem>;
  getReceiptItem(id: string): Promise<ReceiptItem | undefined>;
  getReceiptItems(receiptId: string): Promise<ReceiptItem[]>;
  countReceiptItems(receiptId: string): Promise<number>;
  updateReceiptItem(id: string, item: Partial<InsertReceiptItem>): Promise<ReceiptItem>;
  deleteReceiptItem(id: string): Promise<void>;
  clearReceiptItems(receiptId: string): Promise<void>;

  // People operations
  createPerson(person: InsertPerson): Promise<Person>;
  getPerson(id: string): Promise<Person | undefined>;
  getAllPeople(userId: string): Promise<Array<Person & TabHistory>>;
  getRegulars(userId: string): Promise<Person[]>;
  updatePerson(id: string, person: Partial<InsertPerson>): Promise<Person>;
  deletePerson(id: string): Promise<"deleted" | "archived">;
  getSelfPerson(userId: string): Promise<Person>;
  mergePeople(userId: string, fromId: string, intoId: string): Promise<void>;

  // Receipt People operations
  addPersonToReceipt(receiptId: string, personId: string): Promise<ReceiptPerson>;
  removePersonFromReceipt(receiptId: string, personId: string): Promise<void>;
  getReceiptPeople(receiptId: string): Promise<Array<Person & { paidBackAt: Date | null }>>;
  setPaidBack(receiptId: string, personId: string, paidBack: boolean): Promise<boolean>;

  // Payment operations
  createPayment(payment: InsertPayment): Promise<Payment>;
  getPayment(id: string): Promise<Payment | undefined>;
  getPayments(receiptId: string): Promise<Payment[]>;
  deletePayment(id: string): Promise<void>;
  calculateSettlement(receiptId: string): Promise<Array<{ from: Person; to: Person; amount: string }>>;
}

export class DatabaseStorage implements IStorage {
  // Auth / User operations
  async createUser(email: string, passwordHash: string, name: string): Promise<User> {
    const [result] = await db.insert(users).values({ email, passwordHash, name }).returning();
    return result;
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    const [result] = await db.select().from(users).where(eq(users.email, email.toLowerCase()));
    return result;
  }

  async getUserById(id: string): Promise<User | undefined> {
    const [result] = await db.select().from(users).where(eq(users.id, id));
    return result;
  }

  async setUserResetToken(userId: string, token: string, expiry: Date): Promise<void> {
    await db.update(users).set({ resetToken: token, resetTokenExpiry: expiry }).where(eq(users.id, userId));
  }

  async getUserByResetToken(token: string): Promise<User | undefined> {
    const [result] = await db.select().from(users).where(eq(users.resetToken, token));
    return result;
  }

  async updateUserPassword(userId: string, passwordHash: string): Promise<void> {
    await db.update(users).set({ passwordHash, resetToken: null, resetTokenExpiry: null }).where(eq(users.id, userId));
  }

  /** Signs a user out on every device: drops their rows from connect-pg-simple's session table. */
  async deleteUserSessions(userId: string): Promise<void> {
    await db.execute(sql`DELETE FROM "session" WHERE sess->>'userId' = ${userId}`);
  }

  // Receipt operations
  async createReceipt(receipt: InsertReceipt): Promise<Receipt> {
    const [result] = await db.insert(receipts).values(receipt).returning();
    return result;
  }

  async getReceipt(id: string): Promise<Receipt | undefined> {
    const [result] = await db.select().from(receipts).where(eq(receipts.id, id));
    return result;
  }

  async getAllReceipts(userId: string): Promise<Receipt[]> {
    return await db
      .select()
      .from(receipts)
      .where(eq(receipts.userId, userId))
      .orderBy(desc(receipts.date));
  }

  async updateReceipt(id: string, receipt: Partial<InsertReceipt>): Promise<Receipt> {
    const [result] = await db
      .update(receipts)
      .set(receipt)
      .where(eq(receipts.id, id))
      .returning();
    return result;
  }

  async deleteReceipt(id: string): Promise<void> {
    await deleteReceiptCascade(db, id);
  }

  async replaceReceiptContents(id: string, userId: string, data: ReplaceReceiptContents) {
    return replaceReceiptContents(db, id, userId, data);
  }

  // Idempotent: links already sent to diners keep working when the organizer
  // shares again (e.g. re-running the wizard). Only mints a token if none exists.
  async generateShareToken(id: string): Promise<Receipt | undefined> {
    const [result] = await db
      .update(receipts)
      .set({ shareToken: sql`coalesce(${receipts.shareToken}, ${crypto.randomUUID()})` })
      .where(eq(receipts.id, id))
      .returning();
    return result;
  }

  async getReceiptByShareToken(token: string): Promise<Receipt | undefined> {
    const [result] = await db
      .select()
      .from(receipts)
      .where(eq(receipts.shareToken, token));
    return result;
  }

  async userHasReceiptWithImage(userId: string, imageUrl: string): Promise<boolean> {
    const [result] = await db
      .select({ id: receipts.id })
      .from(receipts)
      .where(and(eq(receipts.userId, userId), eq(receipts.imageUrl, imageUrl)))
      .limit(1);
    return !!result;
  }

  // Receipt Item operations
  async createReceiptItem(item: InsertReceiptItem): Promise<ReceiptItem> {
    const [result] = await db.insert(receiptItems).values(item as any).returning();
    return result;
  }

  async getReceiptItem(id: string): Promise<ReceiptItem | undefined> {
    const [result] = await db.select().from(receiptItems).where(eq(receiptItems.id, id));
    return result;
  }

  async getReceiptItems(receiptId: string): Promise<ReceiptItem[]> {
    return await db
      .select()
      .from(receiptItems)
      .where(eq(receiptItems.receiptId, receiptId));
  }

  async countReceiptItems(receiptId: string): Promise<number> {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(receiptItems)
      .where(eq(receiptItems.receiptId, receiptId));
    return row?.count ?? 0;
  }

  async updateReceiptItem(id: string, item: Partial<InsertReceiptItem>): Promise<ReceiptItem> {
    const existing = await db.select().from(receiptItems).where(eq(receiptItems.id, id)).limit(1);
    if (!existing.length) {
      throw new Error("Item not found");
    }
    
    const updateData: any = {
      ...item,
      assignedTo: item.assignedTo !== undefined ? item.assignedTo : existing[0].assignedTo
    };
    
    const [result] = await db
      .update(receiptItems)
      .set(updateData)
      .where(eq(receiptItems.id, id))
      .returning();
    return result;
  }

  async deleteReceiptItem(id: string): Promise<void> {
    await db.delete(receiptItems).where(eq(receiptItems.id, id));
  }

  async clearReceiptItems(receiptId: string): Promise<void> {
    await db.delete(receiptItems).where(eq(receiptItems.receiptId, receiptId));
  }

  // People operations
  async createPerson(person: InsertPerson): Promise<Person> {
    const [result] = await db.insert(people).values(person).returning();
    return result;
  }

  async getPerson(id: string): Promise<Person | undefined> {
    const [result] = await db.select().from(people).where(eq(people.id, id));
    return result;
  }

  /** Every saved diner, most likely to be on the next tab first. */
  async getAllPeople(userId: string): Promise<Array<Person & TabHistory>> {
    const [allPeople, tabs] = await Promise.all([
      db.select().from(people).where(and(eq(people.userId, userId), isNull(people.archivedAt))),
      db
        .select({ personId: receiptPeople.personId, date: receipts.date })
        .from(receiptPeople)
        .innerJoin(people, eq(receiptPeople.personId, people.id))
        .innerJoin(receipts, eq(receiptPeople.receiptId, receipts.id))
        .where(eq(people.userId, userId)),
    ]);
    return rankDiners(allPeople, tabs);
  }

  async getRegulars(userId: string): Promise<Person[]> {
    return await db
      .select()
      .from(people)
      .where(and(eq(people.userId, userId), eq(people.isRegular, 1), isNull(people.archivedAt)));
  }

  async updatePerson(id: string, person: Partial<InsertPerson>): Promise<Person> {
    const [result] = await db
      .update(people)
      .set(person)
      .where(eq(people.id, id))
      .returning();
    return result;
  }

  /** Deletes a diner never on a tab; archives one on past tabs so those tabs don't change. */
  async deletePerson(id: string): Promise<"deleted" | "archived"> {
    return removeSavedDiner(db, id);
  }

  /** The signed-in user's own diner record (linked once; see resolveSelfPerson). */
  async getSelfPerson(userId: string): Promise<Person> {
    return resolveSelfPerson(db, userId);
  }

  async mergePeople(userId: string, fromId: string, intoId: string): Promise<void> {
    await mergeDiners(db, userId, fromId, intoId);
  }


  // Receipt People operations
  async addPersonToReceipt(receiptId: string, personId: string): Promise<ReceiptPerson> {
    const [result] = await db
      .insert(receiptPeople)
      .values({ receiptId, personId })
      .returning();
    return result;
  }

  async removePersonFromReceipt(receiptId: string, personId: string): Promise<void> {
    await removeDinerFromReceipt(db, receiptId, personId);
  }

  async getReceiptPeople(receiptId: string): Promise<Array<Person & { paidBackAt: Date | null }>> {
    const result = await db
      .select({
        id: people.id,
        userId: people.userId,
        name: people.name,
        phone: people.phone,
        email: people.email,
        venmoUsername: people.venmoUsername,
        isRegular: people.isRegular,
        archivedAt: people.archivedAt,
        paidBackAt: receiptPeople.paidBackAt,
      })
      .from(receiptPeople)
      .innerJoin(people, eq(receiptPeople.personId, people.id))
      .where(eq(receiptPeople.receiptId, receiptId));
    
    return result;
  }

  /** Marks a diner on this tab as having paid the payer back (or not). False if they aren't on it. */
  async setPaidBack(receiptId: string, personId: string, paidBack: boolean): Promise<boolean> {
    const rows = await db
      .update(receiptPeople)
      .set({ paidBackAt: paidBack ? new Date() : null })
      .where(and(eq(receiptPeople.receiptId, receiptId), eq(receiptPeople.personId, personId)))
      .returning({ id: receiptPeople.id });
    return rows.length > 0;
  }

  // Payment operations
  async createPayment(payment: InsertPayment): Promise<Payment> {
    const [result] = await db.insert(payments).values(payment).returning();
    return result;
  }

  async getPayment(id: string): Promise<Payment | undefined> {
    const [result] = await db.select().from(payments).where(eq(payments.id, id));
    return result;
  }

  async getPayments(receiptId: string): Promise<Payment[]> {
    return await db
      .select()
      .from(payments)
      .where(eq(payments.receiptId, receiptId));
  }

  async deletePayment(id: string): Promise<void> {
    await db.delete(payments).where(eq(payments.id, id));
  }

  async calculateSettlement(receiptId: string): Promise<Array<{ from: Person; to: Person; amount: string }>> {
    const receipt = await this.getReceipt(receiptId);
    if (!receipt) {
      throw new Error("Receipt not found");
    }

    const items = await this.getReceiptItems(receiptId);
    const receiptPayments = await this.getPayments(receiptId);
    const receiptPeopleList = await this.getReceiptPeople(receiptId);

    const personTotals = getPersonTotals(items, {
      subtotal: parseFloat(receipt.subtotal),
      tax: parseFloat(receipt.tax),
      tip: parseFloat(receipt.tip),
      fees: parseFloat(receipt.fees ?? "0") || 0,
    });
    const owedByPerson = new Map<string, number>();
    receiptPeopleList.forEach(person => {
      owedByPerson.set(person.id, personTotals.get(person.id)?.total ?? 0);
    });

    const paidByPerson = new Map<string, number>();
    receiptPeopleList.forEach(person => {
      paidByPerson.set(person.id, 0);
    });
    receiptPayments.forEach(payment => {
      const current = paidByPerson.get(payment.personId) || 0;
      paidByPerson.set(payment.personId, current + parseFloat(payment.amount));
    });

    const balances = new Map<string, number>();
    receiptPeopleList.forEach(person => {
      const owed = owedByPerson.get(person.id) || 0;
      const paid = paidByPerson.get(person.id) || 0;
      balances.set(person.id, paid - owed);
    });

    const settlements: Array<{ from: Person; to: Person; amount: string }> = [];
    const creditors: Array<{ person: Person; amount: number }> = [];
    const debtors: Array<{ person: Person; amount: number }> = [];

    balances.forEach((balance, personId) => {
      const person = receiptPeopleList.find(p => p.id === personId);
      if (!person) return;
      if (balance > 0.01) {
        creditors.push({ person, amount: balance });
      } else if (balance < -0.01) {
        debtors.push({ person, amount: -balance });
      }
    });

    let creditorIndex = 0;
    let debtorIndex = 0;

    while (creditorIndex < creditors.length && debtorIndex < debtors.length) {
      const creditor = creditors[creditorIndex];
      const debtor = debtors[debtorIndex];
      const settlementAmount = Math.min(creditor.amount, debtor.amount);
      if (settlementAmount > 0.01) {
        settlements.push({
          from: debtor.person,
          to: creditor.person,
          amount: settlementAmount.toFixed(2)
        });
      }
      creditor.amount -= settlementAmount;
      debtor.amount -= settlementAmount;
      if (creditor.amount < 0.01) creditorIndex++;
      if (debtor.amount < 0.01) debtorIndex++;
    }

    return settlements;
  }
}

export const storage = new DatabaseStorage();
