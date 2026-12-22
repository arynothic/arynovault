import { ApiError } from "./errors";

const argon2id = { algorithm: "argon2id", memoryCost: 19 * 1024, timeCost: 2 } as const;

export async function createPasswordService(maxConcurrent: number) {
  const dummyHash = await Bun.password.hash(crypto.randomUUID(), argon2id);
  let inFlight = 0;

  async function run<T>(operation: () => Promise<T>): Promise<T> {
    if (inFlight >= maxConcurrent) {
      throw new ApiError(503, "SERVICE_BUSY", "Sign-in is busy. Try again shortly.");
    }
    inFlight++;
    try {
      return await operation();
    } finally {
      inFlight--;
    }
  }

  return {
    hash: (password: string) => run(() => Bun.password.hash(password, argon2id)),
    // A missing account still pays for Argon2id verification before the generic login error.
    verify: (password: string, hash = dummyHash) => run(() => Bun.password.verify(password, hash, "argon2id")),
  };
}

export type PasswordService = Awaited<ReturnType<typeof createPasswordService>>;
