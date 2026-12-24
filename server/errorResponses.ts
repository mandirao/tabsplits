import type { Response } from "express";
import { ZodError } from "zod";
import { fromError } from "zod-validation-error";

const GENERIC_ERROR = "Something went wrong. Please try again.";

// Unexpected failures are logged here and answered with a generic message, so
// database or provider error text never reaches the browser.
export function serverError(res: Response, error: unknown, message = GENERIC_ERROR) {
  console.error(error);
  res.status(500).json({ message });
}

// Invalid input gets zod's readable explanation; anything else is a server error.
export function badRequestOr500(res: Response, error: unknown) {
  if (error instanceof ZodError) {
    res.status(400).json({ message: fromError(error).toString() });
    return;
  }
  serverError(res, error);
}
