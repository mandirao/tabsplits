import type { Express, Request, Response, NextFunction } from "express";
import { createServer, type Server } from "http";
import { randomBytes } from "crypto";
import { storage } from "./storage";
import { db } from "./db";
import { getResendClient } from "./resend";
import { ipRateLimit, userRateLimit } from "./rateLimit";
import { sql, gte, isNotNull } from "drizzle-orm";
import { users as usersTable, receipts as receiptsTable } from "../shared/schema";
import { 
  insertReceiptItemSchema, 
  insertPersonSchema,
  insertPaymentSchema,
  updateReceiptSchema,
  updateReceiptItemSchema,
  updatePersonSchema,
  registerSchema,
  loginSchema,
  createReceiptSchema,
  MAX_PASSWORD_LENGTH,
  MAX_ITEMS_PER_RECEIPT,
  type Receipt,
  type Person,
} from "../shared/schema";
import { fromError } from "zod-validation-error";
import { z } from "zod";
import OpenAI from "openai";
import { registerObjectStorageRoutes } from "./objectStorage";
import { canAttachImageUrl } from "./objectAccess";
import { getAppBaseUrl, hashResetToken } from "./requestSecurity";
import { badRequestOr500, serverError } from "./errorResponses";
import { replaceReceiptContentsSchema } from "./receiptWrites";
import { RECEIPT_SCAN_PROMPT, RECEIPT_REREAD_PROMPT, normalizeScanResult, normalizeReread } from "./receiptScan";
import bcrypt from "bcrypt";

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

// ─── Auth middleware ──────────────────────────────────────────────────────────

function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.session.userId) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  next();
}

const ADMIN_EMAILS = new Set(
  (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map(email => email.trim().toLowerCase())
    .filter(Boolean)
);

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const email = req.session.userEmail?.toLowerCase();
  if (!email || !ADMIN_EMAILS.has(email)) {
    return res.status(403).json({ message: "Forbidden" });
  }
  next();
}

// Signing in starts a fresh session (new cookie ID), so a session ID planted
// before login can't be used to ride along afterwards (session fixation).
function startSession(req: Request, user: { id: string; email: string; name: string }): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.regenerate(err => {
      if (err) return reject(err);
      req.session.userId = user.id;
      req.session.userEmail = user.email;
      req.session.userName = user.name;
      req.session.save(saveErr => (saveErr ? reject(saveErr) : resolve()));
    });
  });
}

// ─── Ownership helpers ────────────────────────────────────────────────────────

async function getOwnedReceipt(
  receiptId: string,
  userId: string,
  res: Response
): Promise<Receipt | null> {
  const receipt = await storage.getReceipt(receiptId);
  if (!receipt) {
    res.status(404).json({ message: "Receipt not found" });
    return null;
  }
  if (receipt.userId !== userId) {
    res.status(403).json({ message: "Forbidden" });
    return null;
  }
  return receipt;
}

async function getOwnedPerson(
  personId: string,
  userId: string,
  res: Response
): Promise<Person | null> {
  const person = await storage.getPerson(personId);
  if (!person) {
    res.status(404).json({ message: "Person not found" });
    return null;
  }
  if (person.userId !== userId) {
    res.status(403).json({ message: "Forbidden" });
    return null;
  }
  return person;
}

export async function registerRoutes(app: Express): Promise<Server> {
  registerObjectStorageRoutes(app);

  // ─── Auth routes (public) ────────────────────────────────────────────────

  app.get("/api/auth/me", (req, res) => {
    if (!req.session.userId) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    res.json({
      id: req.session.userId,
      email: req.session.userEmail,
      name: req.session.userName,
    });
  });

  app.post("/api/auth/register", ipRateLimit(5, 60 * 60 * 1000, "Too many accounts created from this device. Try again in an hour."), async (req, res) => {
    try {
      const { email, password, name } = registerSchema.parse(req.body);
      const existing = await storage.getUserByEmail(email);
      if (existing) {
        return res.status(409).json({ message: "An account with this email already exists" });
      }
      const passwordHash = await bcrypt.hash(password, 12);
      const user = await storage.createUser(email.toLowerCase(), passwordHash, name);
      await startSession(req, user);
      res.status(201).json({ id: user.id, email: user.email, name: user.name });
    } catch (error) {
      badRequestOr500(res, error);
    }
  });

  app.post("/api/auth/login", ipRateLimit(10, 15 * 60 * 1000, "Too many sign-in attempts. Please wait 15 minutes and try again."), async (req, res) => {
    try {
      const { email, password } = loginSchema.parse(req.body);
      const user = await storage.getUserByEmail(email);
      if (!user) {
        return res.status(401).json({ message: "Invalid email or password" });
      }
      const valid = await bcrypt.compare(password, user.passwordHash);
      if (!valid) {
        return res.status(401).json({ message: "Invalid email or password" });
      }
      await startSession(req, user);
      res.json({ id: user.id, email: user.email, name: user.name });
    } catch (error) {
      badRequestOr500(res, error);
    }
  });

  app.post("/api/auth/logout", (req, res) => {
    req.session.destroy(() => {
      res.clearCookie("connect.sid");
      res.status(204).send();
    });
  });

  app.post("/api/auth/forgot-password", ipRateLimit(5, 15 * 60 * 1000, "Too many reset attempts. Please wait 15 minutes and try again."), async (req, res) => {
    try {
      const { email } = req.body;
      if (!email || typeof email !== "string") {
        return res.status(400).json({ message: "Email is required" });
      }
      // Always return the same response body so the API never reveals
      // whether an email address is registered (prevents enumeration).
      const NEUTRAL_MESSAGE = "If an account exists for that email, a reset link has been sent.";
      const user = await storage.getUserByEmail(email.trim().toLowerCase());
      if (!user) {
        return res.json({ message: NEUTRAL_MESSAGE });
      }
      const token = randomBytes(32).toString("hex");
      const expiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
      await storage.setUserResetToken(user.id, hashResetToken(token), expiry);

      // Configured origin, never the request's Host header (see getAppBaseUrl).
      const resetUrl = `${getAppBaseUrl(process.env, req.headers.host)}/reset-password?token=${token}`;

      try {
        const { client, fromEmail } = await getResendClient();
        await client.emails.send({
          from: `Tab Splits <${fromEmail}>`,
          to: user.email,
          subject: "Reset your Tab Splits password",
          html: `
            <div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px">
              <h2 style="margin:0 0 8px;font-size:20px">Reset your password</h2>
              <p style="color:#555;margin:0 0 24px">
                We received a request to reset the password for your Tab Splits account.<br>
                This link expires in 1 hour.
              </p>
              <a href="${resetUrl}"
                 style="display:inline-block;padding:12px 24px;background:#f59e0b;color:#fff;
                        text-decoration:none;border-radius:8px;font-weight:600">
                Reset Password
              </a>
              <p style="color:#aaa;font-size:12px;margin-top:32px">
                If you didn't request this, you can safely ignore this email.
              </p>
            </div>
          `,
        });
      } catch (emailErr) {
        console.error("Failed to send password reset email:", emailErr);
        // Still return success — don't leak internal errors to the client
      }

      res.json({ message: NEUTRAL_MESSAGE });
    } catch (error) {
      serverError(res, error);
    }
  });

  app.post("/api/auth/reset-password", ipRateLimit(10, 15 * 60 * 1000), async (req, res) => {
    try {
      const { token, password } = req.body;
      if (!token || !password || typeof token !== "string" || typeof password !== "string") {
        return res.status(400).json({ message: "Token and password are required" });
      }
      if (password.length < 8) {
        return res.status(400).json({ message: "Password must be at least 8 characters" });
      }
      if (password.length > MAX_PASSWORD_LENGTH) {
        return res.status(400).json({ message: `Password must be at most ${MAX_PASSWORD_LENGTH} characters` });
      }
      const user = await storage.getUserByResetToken(hashResetToken(token));
      if (!user || !user.resetTokenExpiry) {
        return res.status(400).json({ message: "Invalid or expired reset link" });
      }
      if (new Date() > new Date(user.resetTokenExpiry)) {
        return res.status(400).json({ message: "Reset link has expired. Please request a new one." });
      }
      const passwordHash = await bcrypt.hash(password, 12);
      await storage.updateUserPassword(user.id, passwordHash);
      // Whoever knew the old password is signed out everywhere.
      await storage.deleteUserSessions(user.id);
      res.json({ message: "Password updated successfully" });
    } catch (error) {
      serverError(res, error);
    }
  });

  // ─── Shared receipt routes (public — no auth required) ───────────────────

  app.get("/api/share/:token", async (req, res) => {
    try {
      const receipt = await storage.getReceiptByShareToken(req.params.token);
      if (!receipt) {
        return res.status(404).json({ message: "Receipt not found" });
      }
      
      const items = await storage.getReceiptItems(receipt.id);
      const receiptPeople = await storage.getReceiptPeople(receipt.id);
      
      // The payer is usually on the tab; otherwise only the receipt owner's own
      // diner record may be shown, never someone else's.
      const payerFallback = receipt.paidById && !receiptPeople.some(p => p.id === receipt.paidById)
        ? await storage.getPerson(receipt.paidById)
        : undefined;
      const paidByPerson = receipt.paidById
        ? receiptPeople.find(p => p.id === receipt.paidById)
          ?? (payerFallback && payerFallback.userId === receipt.userId ? payerFallback : null)
        : null;
      
      const assignedPersonIds = new Set<string>();
      items.forEach(item => {
        ((item.assignedTo as string[]) || []).forEach(id => assignedPersonIds.add(id));
      });

      const redactedPeople = receiptPeople
        .filter(person => assignedPersonIds.has(person.id))
        .map(person => ({ id: person.id, name: person.name }));
      
      const redactedReceipt = {
        id: receipt.id,
        restaurantName: receipt.restaurantName,
        date: receipt.date,
        subtotal: receipt.subtotal,
        tax: receipt.tax,
        tip: receipt.tip,
        total: receipt.total,
        fees: receipt.fees,
        feeLabel: receipt.feeLabel,
        // Scope the image URL to this share token; /objects checks it against this receipt.
        imageUrl: receipt.imageUrl?.startsWith("/objects/")
          ? `${receipt.imageUrl}?share=${encodeURIComponent(req.params.token)}`
          : receipt.imageUrl,
        paidById: receipt.paidById,
        paidByName: paidByPerson?.name || null,
        paidByVenmo: paidByPerson?.venmoUsername || null,
      };
      
      // Lets the shared page say amounts may still change while items are
      // unassigned. Items not adding up to the subtotal is the organizer's to
      // fix, so it's shown only to them and never sent here.
      const status = {
        allItemsAssigned: items.every(item => ((item.assignedTo as string[]) || []).length > 0),
      };

      res.json({ receipt: redactedReceipt, items, people: redactedPeople, status });
    } catch (error) {
      serverError(res, error);
    }
  });

  // ─── All routes below require auth ───────────────────────────────────────

  app.post("/api/scan-receipt", requireAuth, userRateLimit(30, 60 * 60 * 1000, "Scan limit reached. You can scan up to 30 receipts per hour."), async (req, res) => {
    try {
      const { image } = req.body;
      if (!image) return res.status(400).json({ message: "No image provided" });

      const completion = await openai.chat.completions.create({
        model: "gpt-4o",
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: RECEIPT_SCAN_PROMPT
              },
              {
                type: "image_url",
                image_url: { url: `data:image/jpeg;base64,${image}` }
              }
            ]
          }
        ],
        max_tokens: 2000,
      });

      const content = completion.choices[0]?.message?.content;
      if (!content) throw new Error("No response from vision model");

      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (!jsonMatch) throw new Error("Could not parse JSON from response");

      const data = JSON.parse(jsonMatch[0]);

      res.json(normalizeScanResult(data));
    } catch (error) {
      serverError(res, error, "Couldn't read that receipt. Try another photo, or enter the items yourself.");
    }
  });

  // A second, independent read of the photo, for finding which line is behind a
  // totals mismatch. The comparison itself is shared/findMismatch.ts.
  app.post("/api/reread-receipt", requireAuth, userRateLimit(30, 60 * 60 * 1000, "You've checked a lot of receipts this hour. Try again later."), async (req, res) => {
    const { image } = req.body;
    if (typeof image !== "string" || !image) return res.status(400).json({ message: "No image provided" });
    try {
      const completion = await openai.chat.completions.create({
        model: "gpt-4o",
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [{
          role: "user",
          content: [
            { type: "text", text: RECEIPT_REREAD_PROMPT },
            { type: "image_url", image_url: { url: `data:image/jpeg;base64,${image}`, detail: "high" } },
          ],
        }],
        max_tokens: 4000,
      });
      res.json(normalizeReread(JSON.parse(completion.choices[0]?.message?.content ?? "")));
    } catch (error) {
      serverError(res, error, "Couldn't read the photo again.");
    }
  });

  // ─── AI categorize items ───────────────────────────────────────────────────

  app.post("/api/receipts/:id/categorize", requireAuth, userRateLimit(60, 60 * 60 * 1000, "Too many requests. Please try again in a little while."), async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.id, req.session.userId!, res);
      if (!owned) return;

      const items = await storage.getReceiptItems(req.params.id);
      if (items.length === 0) return res.json([]);

      const itemList = items.map(i => `${i.id}|${i.name}`).join("\n");

      const completion = await openai.chat.completions.create({
        model: "gpt-4o",
        messages: [{
          role: "user",
          content: `Categorize each restaurant menu item as exactly one of: "appetizer", "meal", "drink", "dessert", or "other", and say whether it was clearly ordered for the whole table to share.

Category rules:
- "appetizer": starters — shared plates, small bites, dips, spreads, anything served before the main course
- "meal": main courses — entrees, salads, soups, sandwiches, sides, any savory dish that is a full portion
- "drink": any beverage — water, soda, juice, coffee, tea, beer, wine, cocktails, smoothies
- "dessert": sweets — ice cream, cake, pie, cookies, pastries, any post-meal sweet
- "other": service charges, fees, non-food items

Shared rules ("shared": true only when the item itself is plainly for the table):
- Bottles of wine or sake, pitchers, carafes, beer towers, punch bowls, large-format cocktails
- Platters, boards, towers, "for the table", "family style", "for 2"/"for 4" dishes, whole fish/roasts sold for a group, bread service
- NOT single servings: a glass of wine, a cocktail, an entree, a starter for one. When unsure, false

Items (format: id|name):
${itemList}

Return ONLY a JSON object mapping each ID to its category and shared flag: {"id1": {"category": "meal", "shared": false}, "id2": {"category": "drink", "shared": true}, ...}`,
        }],
        max_tokens: 3000,
      });

      const content = completion.choices[0]?.message?.content || "";
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (!jsonMatch) return serverError(res, new Error("Categorize: no JSON in model response"), "Couldn't sort the items into categories. Please try again.");

      const results: Record<string, unknown> = JSON.parse(jsonMatch[0]);
      const validCategories = ["appetizer", "meal", "drink", "dessert", "other"];

      const updatedItems = await Promise.all(
        items.map(item => {
          const result = results[item.id];
          // Accept the older bare-string answer ("meal") as well as {category, shared}.
          const cat = typeof result === "string" ? result : (result as any)?.category;
          const category = validCategories.includes(cat) ? cat : "other";
          const shared = typeof result === "object" && result !== null && (result as any).shared === true;
          return storage.updateReceiptItem(item.id, { category, shared } as any);
        })
      );

      res.json(updatedItems);
    } catch (error) {
      serverError(res, error, "Couldn't sort the items into categories. Please try again.");
    }
  });

  // ─── Receipt routes ───────────────────────────────────────────────────────

  app.post("/api/receipts", requireAuth, async (req, res) => {
    try {
      const validatedData = createReceiptSchema.parse({
        ...req.body,
        userId: req.session.userId,
      });
      if (!canAttachImageUrl(validatedData.imageUrl, req.session.userId!)) {
        return res.status(400).json({ message: "Invalid receipt image" });
      }
      const receipt = await storage.createReceipt(validatedData);
      res.json(receipt);
    } catch (error) {
      badRequestOr500(res, error);
    }
  });

  app.get("/api/receipts", requireAuth, async (req, res) => {
    try {
      const receipts = await storage.getAllReceipts(req.session.userId!);
      res.json(receipts);
    } catch (error) {
      serverError(res, error);
    }
  });

  app.get("/api/receipts/:id", requireAuth, async (req, res) => {
    try {
      const receipt = await getOwnedReceipt(req.params.id, req.session.userId!, res);
      if (!receipt) return;
      res.json(receipt);
    } catch (error) {
      serverError(res, error);
    }
  });

  app.patch("/api/receipts/:id", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.id, req.session.userId!, res);
      if (!owned) return;
      const validatedData = updateReceiptSchema.parse(req.body);
      if (!canAttachImageUrl(validatedData.imageUrl, req.session.userId!, owned.imageUrl)) {
        return res.status(400).json({ message: "Invalid receipt image" });
      }
      // The payer must be one of your own diners (the share page shows their name and Venmo).
      if (validatedData.paidById && validatedData.paidById !== owned.paidById) {
        const payer = await storage.getPerson(validatedData.paidById);
        if (!payer || payer.userId !== req.session.userId) {
          return res.status(400).json({ message: "Invalid payer" });
        }
      }
      // Wizard progress only moves forward, and the first finish is the one kept.
      if (validatedData.wizardStep != null && validatedData.wizardStep <= (owned.wizardStep ?? -1)) delete validatedData.wizardStep;
      if (validatedData.wizardCompletedAt && owned.wizardCompletedAt) delete validatedData.wizardCompletedAt;
      if (Object.keys(validatedData).length === 0) return res.json(owned);
      const receipt = await storage.updateReceipt(req.params.id, validatedData);
      res.json(receipt);
    } catch (error) {
      badRequestOr500(res, error);
    }
  });

  app.delete("/api/receipts/:id", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.id, req.session.userId!, res);
      if (!owned) return;
      await storage.deleteReceipt(req.params.id);
      res.status(204).send();
    } catch (error) {
      serverError(res, error);
    }
  });

  // ─── Receipt Item routes ──────────────────────────────────────────────────

  app.post("/api/receipts/:receiptId/items", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.receiptId, req.session.userId!, res);
      if (!owned) return;
      const validatedData = insertReceiptItemSchema.parse({
        ...req.body,
        receiptId: req.params.receiptId
      });
      if ((await storage.countReceiptItems(req.params.receiptId)) >= MAX_ITEMS_PER_RECEIPT) {
        return res.status(400).json({ message: `A receipt can have at most ${MAX_ITEMS_PER_RECEIPT} items` });
      }
      const item = await storage.createReceiptItem(validatedData);
      res.json(item);
    } catch (error) {
      badRequestOr500(res, error);
    }
  });

  app.get("/api/receipts/:receiptId/items", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.receiptId, req.session.userId!, res);
      if (!owned) return;
      const items = await storage.getReceiptItems(req.params.receiptId);
      res.json(items);
    } catch (error) {
      serverError(res, error);
    }
  });

  app.patch("/api/items/:id", requireAuth, async (req, res) => {
    try {
      const item = await storage.getReceiptItem(req.params.id);
      if (!item) return res.status(404).json({ message: "Item not found" });
      const owned = await getOwnedReceipt(item.receiptId, req.session.userId!, res);
      if (!owned) return;
      const validatedData = updateReceiptItemSchema.parse(req.body);
      const updated = await storage.updateReceiptItem(req.params.id, validatedData);
      res.json(updated);
    } catch (error) {
      badRequestOr500(res, error);
    }
  });

  app.delete("/api/items/:id", requireAuth, async (req, res) => {
    try {
      const item = await storage.getReceiptItem(req.params.id);
      if (!item) return res.status(404).json({ message: "Item not found" });
      const owned = await getOwnedReceipt(item.receiptId, req.session.userId!, res);
      if (!owned) return;
      await storage.deleteReceiptItem(req.params.id);
      res.status(204).send();
    } catch (error) {
      serverError(res, error);
    }
  });

  // Atomically replace a receipt's totals and all of its items (re-scan).
  app.put("/api/receipts/:id/contents", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.id, req.session.userId!, res);
      if (!owned) return;
      const parsed = replaceReceiptContentsSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: `The scan result couldn't be used (${fromError(parsed.error).toString()}). Your receipt wasn't changed.`,
        });
      }
      const result = await storage.replaceReceiptContents(req.params.id, req.session.userId!, parsed.data);
      res.json(result);
    } catch (error) {
      console.error("Replace receipt contents failed:", error);
      res.status(500).json({ message: "Couldn't save the re-scanned items. Your receipt wasn't changed." });
    }
  });

  app.delete("/api/receipts/:id/items", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.id, req.session.userId!, res);
      if (!owned) return;
      await storage.clearReceiptItems(req.params.id);
      res.status(204).send();
    } catch (error) {
      serverError(res, error);
    }
  });

  // ─── People routes ────────────────────────────────────────────────────────

  app.post("/api/people", requireAuth, async (req, res) => {
    try {
      const validatedData = insertPersonSchema.parse({
        ...req.body,
        userId: req.session.userId,
      });
      const person = await storage.createPerson(validatedData);
      res.json(person);
    } catch (error) {
      badRequestOr500(res, error);
    }
  });

  // Your own diner record: the app adds it to your tabs and makes it the payer.
  app.get("/api/me/person", requireAuth, async (req, res) => {
    try {
      res.json(await storage.getSelfPerson(req.session.userId!));
    } catch (error) {
      serverError(res, error);
    }
  });

  app.get("/api/people", requireAuth, async (req, res) => {
    try {
      const allPeople = await storage.getAllPeople(req.session.userId!);
      res.json(allPeople);
    } catch (error) {
      serverError(res, error);
    }
  });

  app.get("/api/people/regulars", requireAuth, async (req, res) => {
    try {
      const regulars = await storage.getRegulars(req.session.userId!);
      res.json(regulars);
    } catch (error) {
      serverError(res, error);
    }
  });

  app.patch("/api/people/:id", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedPerson(req.params.id, req.session.userId!, res);
      if (!owned) return;
      const validatedData = updatePersonSchema.parse(req.body);
      const person = await storage.updatePerson(req.params.id, validatedData);
      res.json(person);
    } catch (error) {
      badRequestOr500(res, error);
    }
  });

  app.delete("/api/people/:id", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedPerson(req.params.id, req.session.userId!, res);
      if (!owned) return;
      const result = await storage.deletePerson(req.params.id);
      res.json({ result });
    } catch (error) {
      serverError(res, error);
    }
  });

  // Folds a duplicate diner (:id) into another of the user's diners.
  app.post("/api/people/:id/merge", requireAuth, async (req, res) => {
    try {
      const { intoId } = req.body ?? {};
      if (typeof intoId !== "string" || !intoId) return res.status(400).json({ message: "intoId is required" });
      if (intoId === req.params.id) return res.status(400).json({ message: "Can't merge a diner into themselves" });
      const from = await getOwnedPerson(req.params.id, req.session.userId!, res);
      if (!from) return;
      const into = await getOwnedPerson(intoId, req.session.userId!, res);
      if (!into) return;
      await storage.mergePeople(req.session.userId!, from.id, into.id);
      res.json({ result: "merged" });
    } catch (error) {
      serverError(res, error);
    }
  });

  // ─── Receipt People routes ────────────────────────────────────────────────

  app.get("/api/receipts/:id/people", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.id, req.session.userId!, res);
      if (!owned) return;
      const people = await storage.getReceiptPeople(req.params.id);
      res.json(people);
    } catch (error) {
      serverError(res, error);
    }
  });

  app.post("/api/receipts/:id/people", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.id, req.session.userId!, res);
      if (!owned) return;
      const { personId } = req.body;
      if (!personId) return res.status(400).json({ message: "personId is required" });
      const person = await getOwnedPerson(personId, req.session.userId!, res);
      if (!person) return;
      const receiptPerson = await storage.addPersonToReceipt(req.params.id, personId);
      res.json(receiptPerson);
    } catch (error) {
      serverError(res, error);
    }
  });

  // Settling up: the organizer ticks off who has paid the payer back.
  app.put("/api/receipts/:id/people/:personId/paid-back", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.id, req.session.userId!, res);
      if (!owned) return;
      const { paidBack } = z.object({ paidBack: z.boolean() }).strict().parse(req.body);
      const found = await storage.setPaidBack(req.params.id, req.params.personId, paidBack);
      if (!found) return res.status(404).json({ message: "That person isn't on this tab" });
      res.json({ paidBack });
    } catch (error) {
      badRequestOr500(res, error);
    }
  });

  app.delete("/api/receipts/:id/people/:personId", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.id, req.session.userId!, res);
      if (!owned) return;
      await storage.removePersonFromReceipt(req.params.id, req.params.personId);
      res.status(204).send();
    } catch (error) {
      serverError(res, error);
    }
  });

  // ─── Share token generation ───────────────────────────────────────────────

  app.post("/api/receipts/:id/generate-share-token", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.id, req.session.userId!, res);
      if (!owned) return;
      const receipt = await storage.generateShareToken(req.params.id);
      if (!receipt) return res.status(404).json({ message: "Receipt not found" });
      res.json({ shareToken: receipt.shareToken });
    } catch (error) {
      serverError(res, error);
    }
  });

  // ─── Payment routes ───────────────────────────────────────────────────────

  app.post("/api/receipts/:receiptId/payments", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.receiptId, req.session.userId!, res);
      if (!owned) return;
      const validatedData = insertPaymentSchema.parse({
        ...req.body,
        receiptId: req.params.receiptId
      });
      const person = await getOwnedPerson(validatedData.personId, req.session.userId!, res);
      if (!person) return;
      const payment = await storage.createPayment(validatedData);
      res.json(payment);
    } catch (error) {
      badRequestOr500(res, error);
    }
  });

  app.get("/api/receipts/:receiptId/payments", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.receiptId, req.session.userId!, res);
      if (!owned) return;
      const payments = await storage.getPayments(req.params.receiptId);
      res.json(payments);
    } catch (error) {
      serverError(res, error);
    }
  });

  app.delete("/api/payments/:id", requireAuth, async (req, res) => {
    try {
      const payment = await storage.getPayment(req.params.id);
      if (!payment) return res.status(404).json({ message: "Payment not found" });
      const owned = await getOwnedReceipt(payment.receiptId, req.session.userId!, res);
      if (!owned) return;
      await storage.deletePayment(req.params.id);
      res.status(204).send();
    } catch (error) {
      serverError(res, error);
    }
  });

  app.get("/api/receipts/:receiptId/settlement", requireAuth, async (req, res) => {
    try {
      const owned = await getOwnedReceipt(req.params.receiptId, req.session.userId!, res);
      if (!owned) return;
      const settlement = await storage.calculateSettlement(req.params.receiptId);
      res.json(settlement);
    } catch (error) {
      serverError(res, error);
    }
  });

  // ─── Admin stats ──────────────────────────────────────────────────────────

  app.get("/api/admin/stats", requireAuth, requireAdmin, async (req, res) => {
    try {
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const weekAgo = new Date(today.getTime() - 7 * 24 * 60 * 60 * 1000);
      const monthAgo = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);

      const [
        totalUsersResult,
        newUsersTodayResult,
        newUsersWeekResult,
        totalReceiptsResult,
        receiptsTodayResult,
        receiptsWeekResult,
        receiptsMonthResult,
        scannedResult,
        sharedResult,
        dailyTrend,
        activeAdmins,
      ] = await Promise.all([
        db.select({ count: sql<number>`count(*)::int` }).from(usersTable),
        db.select({ count: sql<number>`count(*)::int` }).from(usersTable).where(gte(usersTable.createdAt, today)),
        db.select({ count: sql<number>`count(*)::int` }).from(usersTable).where(gte(usersTable.createdAt, weekAgo)),
        db.select({ count: sql<number>`count(*)::int` }).from(receiptsTable),
        db.select({ count: sql<number>`count(*)::int` }).from(receiptsTable).where(gte(receiptsTable.date, today)),
        db.select({ count: sql<number>`count(*)::int` }).from(receiptsTable).where(gte(receiptsTable.date, weekAgo)),
        db.select({ count: sql<number>`count(*)::int` }).from(receiptsTable).where(gte(receiptsTable.date, monthAgo)),
        db.select({ count: sql<number>`count(*)::int` }).from(receiptsTable).where(isNotNull(receiptsTable.imageUrl)),
        db.select({ count: sql<number>`count(*)::int` }).from(receiptsTable).where(isNotNull(receiptsTable.shareToken)),
        db.execute(sql`
          SELECT date_trunc('day', date)::date::text AS day, count(*)::int AS count
          FROM receipts
          WHERE date >= ${weekAgo}
          GROUP BY 1
          ORDER BY 1
        `),
        db.execute(sql`
          SELECT count(DISTINCT user_id)::int AS count
          FROM receipts
          WHERE date >= ${weekAgo}
        `),
      ]);

      res.json({
        users: {
          total: totalUsersResult[0]?.count ?? 0,
          newToday: newUsersTodayResult[0]?.count ?? 0,
          newThisWeek: newUsersWeekResult[0]?.count ?? 0,
        },
        receipts: {
          total: totalReceiptsResult[0]?.count ?? 0,
          today: receiptsTodayResult[0]?.count ?? 0,
          thisWeek: receiptsWeekResult[0]?.count ?? 0,
          thisMonth: receiptsMonthResult[0]?.count ?? 0,
          withOcr: scannedResult[0]?.count ?? 0,
          shared: sharedResult[0]?.count ?? 0,
        },
        activeAdminsThisWeek: Number((activeAdmins.rows[0] as any)?.count ?? 0),
        dailyTrend: dailyTrend.rows,
      });
    } catch (error) {
      serverError(res, error);
    }
  });

  const httpServer = createServer(app);
  return httpServer;
}
