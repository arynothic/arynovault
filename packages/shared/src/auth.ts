import { z } from "zod";

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1).max(128),
});

export const registerSchema = loginSchema.extend({
  displayName: z.string().trim().min(1).max(120).refine(
    (value) => !/\p{Cc}/u.test(value),
    "Use a display name without control characters.",
  ),
  password: z.string().min(12).max(128),
});

export const sessionUserSchema = z.object({
  id: z.uuid(),
  email: emailSchema,
  displayName: z.string(),
  createdAt: z.iso.datetime(),
});

export type SessionUser = z.infer<typeof sessionUserSchema>;
export type SessionResponse = { user: SessionUser };
