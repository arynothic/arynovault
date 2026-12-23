import "server-only";

import { cookies } from "next/headers";

export async function appearance() {
  const value = (await cookies()).get("cloudvault_theme")?.value;
  return value === "light" || value === "dark" ? value : null;
}
