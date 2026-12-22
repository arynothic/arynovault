import type { Database } from "./database";

export interface User {
  id: string;
  email: string;
  displayName: string;
  createdAt: Date;
}

interface LoginUser extends User {
  passwordHash: string;
}

interface NewUser {
  email: string;
  displayName: string;
  passwordHash: string;
  quotaBytes: bigint;
}

export interface UserRepository {
  create(input: NewUser): Promise<User | undefined>;
  findByEmail(email: string): Promise<LoginUser | undefined>;
  findById(id: string): Promise<User | undefined>;
}

export function createUserRepository(database: Database): UserRepository {
  return {
    async create({ email, displayName, passwordHash, quotaBytes }) {
      const [user] = await database<User[]>`
        INSERT INTO users (email, display_name, password_hash, quota_bytes)
        VALUES (${email}, ${displayName}, ${passwordHash}, ${quotaBytes})
        ON CONFLICT (email) DO NOTHING
        RETURNING id, email, display_name AS "displayName", created_at AS "createdAt"
      `;
      return user;
    },
    async findByEmail(email) {
      const [user] = await database<LoginUser[]>`
        SELECT id, email, display_name AS "displayName", created_at AS "createdAt", password_hash AS "passwordHash"
        FROM users WHERE email = ${email}
      `;
      return user;
    },
    async findById(id) {
      const [user] = await database<User[]>`
        SELECT id, email, display_name AS "displayName", created_at AS "createdAt"
        FROM users WHERE id = ${id}
      `;
      return user;
    },
  };
}
