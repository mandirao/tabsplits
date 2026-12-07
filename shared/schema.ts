import { sql } from "drizzle-orm";
import { pgTable, text, varchar, numeric, integer, jsonb, timestamp, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  resetToken: varchar("reset_token"),
  resetTokenExpiry: timestamp("reset_token_expiry"),
  // The account holder's own diner record: added to their tabs and pre-selected
  // as payer. Linked once, so renaming that diner doesn't break the link.
  selfPersonId: varchar("self_person_id"),
});

export const receipts = pgTable("receipts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id),
  restaurantName: text("restaurant_name"),
  date: timestamp("date").notNull().defaultNow(),
  subtotal: numeric("subtotal", { precision: 10, scale: 2 }).notNull(),
  tax: numeric("tax", { precision: 10, scale: 2 }).notNull(),
  tip: numeric("tip", { precision: 10, scale: 2 }).notNull(),
  total: numeric("total", { precision: 10, scale: 2 }).notNull(),
  // Restaurant fees charged on top of the subtotal ("District Improvement Fee",
  // "Kitchen Appreciation Fee"…), split among diners like tax. feeLabel keeps the
  // receipt's own wording so diners recognise the line.
  fees: numeric("fees", { precision: 10, scale: 2 }).notNull().default("0"),
  feeLabel: text("fee_label"),
  imageUrl: text("image_url"),
  shareToken: varchar("share_token").unique(),
  paidById: varchar("paid_by_id"),
  diningFormat: text("dining_format"),
  // Guided wizard progress: the furthest step reached (pills up to it stay
  // clickable, and reopening resumes there) and when it was first finished.
  wizardStep: integer("wizard_step"),
  wizardCompletedAt: timestamp("wizard_completed_at"),
});

export const receiptItems = pgTable("receipt_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  receiptId: varchar("receipt_id").notNull().references(() => receipts.id),
  name: text("name").notNull(),
  quantity: integer("quantity").notNull().default(1),
  price: numeric("price", { precision: 10, scale: 2 }).notNull(),
  assignedTo: jsonb("assigned_to").$type<string[]>().default([]),
  assignedQuantities: jsonb("assigned_quantities").$type<Record<string, number>>().default({}),
  category: text("category"),
  // For the whole table (a bottle of wine, a pitcher, a platter): split among
  // everyone automatically, whatever the dining format.
  shared: boolean("shared").notNull().default(false),
});

export const people = pgTable("people", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id),
  name: text("name").notNull(),
  phone: text("phone"),
  email: text("email"),
  venmoUsername: text("venmo_username"),
  isRegular: integer("is_regular").notNull().default(0),
  // Set when removed from the diners list while still on past tabs: hidden
  // from the list and suggestions, but kept so those tabs don't change.
  archivedAt: timestamp("archived_at"),
});

export const receiptPeople = pgTable("receipt_people", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  receiptId: varchar("receipt_id").notNull().references(() => receipts.id),
  personId: varchar("person_id").notNull().references(() => people.id),
  // When this diner paid the payer back; null until the organizer marks it.
  paidBackAt: timestamp("paid_back_at"),
});

export const payments = pgTable("payments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  receiptId: varchar("receipt_id").notNull().references(() => receipts.id),
  personId: varchar("person_id").notNull().references(() => people.id),
  amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const numericStringSchema = z.string().regex(/^\d+(\.\d{1,2})?$/, "Must be a valid numeric string");

// Size limits for user-supplied text and lists. Generous next to any real
// receipt or dinner party; they exist so one request can't store megabytes or
// feed an unbounded item list to the AI.
export const MAX_NAME_LENGTH = 200;
export const MAX_PASSWORD_LENGTH = 200;
export const MAX_ITEMS_PER_RECEIPT = 500;
const MAX_DINERS_PER_ITEM = 100;
const nameText = z.string().max(MAX_NAME_LENGTH);
const contactText = z.string().max(320);
const dinerIds = z.array(z.string().max(64)).max(MAX_DINERS_PER_ITEM);
const dinerShares = z.record(z.string().max(64), z.number().finite().nonnegative().max(1000))
  .refine(shares => Object.keys(shares).length <= MAX_DINERS_PER_ITEM, "Too many diners on one item");

export const insertUserSchema = createInsertSchema(users).omit({ id: true, createdAt: true });
export const insertReceiptSchema = createInsertSchema(receipts, {
  restaurantName: s => s.max(MAX_NAME_LENGTH),
  feeLabel: s => s.max(MAX_NAME_LENGTH),
}).omit({ id: true });
// What a client may send when creating a receipt: the share token is minted by
// the server, and the payer and wizard progress are set later through PATCH
// (where they're checked).
export const createReceiptSchema = insertReceiptSchema.omit({
  shareToken: true,
  paidById: true,
  wizardStep: true,
  wizardCompletedAt: true,
});
export const insertReceiptItemSchema = createInsertSchema(receiptItems, {
  name: s => s.max(MAX_NAME_LENGTH),
  category: s => s.max(50),
  assignedTo: dinerIds.optional(),
  assignedQuantities: dinerShares.optional(),
}).omit({ id: true });
export const insertPersonSchema = createInsertSchema(people, {
  name: s => s.max(MAX_NAME_LENGTH),
  phone: s => s.max(50),
  email: s => s.max(320),
  venmoUsername: s => s.max(100),
}).omit({ id: true, archivedAt: true });
export const insertReceiptPersonSchema = createInsertSchema(receiptPeople).omit({ id: true });
export const insertPaymentSchema = createInsertSchema(payments).omit({ id: true, createdAt: true });

export const registerSchema = z.object({
  email: z.string().email("Please enter a valid email"),
  password: z.string().min(8, "Password must be at least 8 characters").max(MAX_PASSWORD_LENGTH),
  name: z.string().min(1, "Name is required").max(MAX_NAME_LENGTH),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
});

export const updateReceiptSchema = z.object({
  restaurantName: nameText.optional(),
  subtotal: numericStringSchema.optional(),
  tax: numericStringSchema.optional(),
  tip: numericStringSchema.optional(),
  total: numericStringSchema.optional(),
  fees: numericStringSchema.optional(),
  feeLabel: z.string().trim().max(200).nullable().optional(),
  imageUrl: z.string().max(500).optional(),
  paidById: z.string().max(64).nullable().optional(),
  diningFormat: z.enum(["family", "courses", "mixed"]).nullable().optional(),
  wizardStep: z.number().int().min(0).max(8).optional(),
  wizardCompletedAt: z.coerce.date().optional(),
}).strict();

export const updateReceiptItemSchema = z.object({
  name: nameText.optional(),
  quantity: z.number().int().positive().optional(),
  price: numericStringSchema.optional(),
  assignedTo: dinerIds.optional(),
  assignedQuantities: dinerShares.optional(),
  category: z.enum(["appetizer", "meal", "drink", "dessert", "other"]).nullable().optional(),
  shared: z.boolean().optional(),
}).strict();

export const updatePersonSchema = z.object({
  name: nameText.optional(),
  phone: z.string().max(50).nullable().optional(),
  email: contactText.optional(),
  venmoUsername: z.string().max(100).nullable().optional(),
  isRegular: z.number().int().min(0).max(1).optional(),
}).strict();

export type User = typeof users.$inferSelect;
export type InsertUser = z.infer<typeof insertUserSchema>;
export type InsertReceipt = z.infer<typeof insertReceiptSchema>;
export type Receipt = typeof receipts.$inferSelect;
export type InsertReceiptItem = z.infer<typeof insertReceiptItemSchema>;
export type ReceiptItem = typeof receiptItems.$inferSelect;
export type InsertPerson = z.infer<typeof insertPersonSchema>;
export type Person = typeof people.$inferSelect;
export type InsertReceiptPerson = z.infer<typeof insertReceiptPersonSchema>;
export type ReceiptPerson = typeof receiptPeople.$inferSelect;
export type InsertPayment = z.infer<typeof insertPaymentSchema>;
export type Payment = typeof payments.$inferSelect;
