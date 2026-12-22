import type { z } from "zod";
import { ApiError } from "./errors";

export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const decoded = schema.safeParse(input);
  if (!decoded.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "Check the request fields.", decoded.error.issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    })));
  }
  return decoded.data;
}
