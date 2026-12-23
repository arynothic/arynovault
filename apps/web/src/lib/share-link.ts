const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export function shareToken(fragment: string, signIn = false): string | null {
  const prefix = signIn ? "#share=" : "#";
  if (!fragment.startsWith(prefix)) return null;
  const token = fragment.slice(prefix.length);
  return tokenPattern.test(token) ? token : null;
}

export const sharePath = (token: string) => `/share#${token}`;
export const shareSignIn = (token: string) => `/sign-in#share=${token}`;
