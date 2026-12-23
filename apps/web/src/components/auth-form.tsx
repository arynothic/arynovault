"use client";

import { ArrowRight, Eye, EyeOff } from "lucide-react";
import Link from "next/link";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import { browserApi, RequestError } from "../lib/http";
import { sharePath, shareSignIn, shareToken } from "../lib/share-link";

const watchFragment = (callback: () => void) => {
  window.addEventListener("hashchange", callback);
  return () => window.removeEventListener("hashchange", callback);
};

type Field = "displayName" | "email" | "password";
type FieldErrors = Partial<Record<Field, string>>;

export function AuthForm({ registration = false }: { registration?: boolean }) {
  const token = useSyncExternalStore(watchFragment, () => shareToken(window.location.hash, true), () => null);
  const signIn = token ? shareSignIn(token) : "/sign-in";
  const register = token ? `/register#share=${token}` : "/register";
  const [visible, showPassword] = useState(false);
  const [pending, setPending] = useState(false);
  const [created, setCreated] = useState(false);
  const [fields, setFields] = useState<FieldErrors>({});
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const displayName = String(values.get("displayName") ?? "").trim();
    const email = String(values.get("email") ?? "").trim();
    const password = String(values.get("password") ?? "");
    const problems: FieldErrors = {};
    if (registration && (!displayName || displayName.length > 120 || /\p{Cc}/u.test(displayName))) problems.displayName = "Enter a name of up to 120 characters.";
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email) || email.length > 254) problems.email = "Enter a valid email address.";
    if (!password || password.length > 128 || (registration && password.length < 12)) {
      problems.password = registration ? "Use 12 to 128 characters." : "Enter your password.";
    }

    setFields(problems);
    setError("");
    const first = Object.keys(problems)[0];
    if (first) {
      (form.elements.namedItem(first) as HTMLInputElement | null)?.focus();
      return;
    }
    setPending(true);
    let accountCreated = false;
    try {
      if (registration) {
        await browserApi("auth/register", { method: "POST", body: { displayName, email, password } });
        accountCreated = true;
      }
      await browserApi("auth/login", { method: "POST", body: { email, password } });
      window.location.replace(token ? sharePath(token) : "/drive");
    } catch (failure) {
      if (accountCreated) setCreated(true);
      else if (failure instanceof RequestError && failure.detail?.code === "EMAIL_IN_USE") {
        setFields({ email: "This email already has an account. Sign in below." });
        (form.elements.namedItem("email") as HTMLInputElement | null)?.focus();
      } else if (failure instanceof RequestError && failure.detail?.code === "INVALID_CREDENTIALS") {
        setError("Check your email and password, then try signing in again.");
      } else if (failure instanceof RequestError && failure.detail?.code === "VALIDATION_ERROR") {
        const field = failure.detail.issues?.map(({ path }) => path).find((path): path is Field =>
          path === "displayName" || path === "email" || path === "password");
        if (field) {
          const guidance = { displayName: "Enter a name of up to 120 characters.", email: "Enter a valid email address.", password: "Check the password length." };
          setFields({ [field]: guidance[field] });
          (form.elements.namedItem(field) as HTMLInputElement | null)?.focus();
        } else setError("Check the form fields and try again.");
      } else {
        setError(failure instanceof RequestError ? failure.message : "Unable to sign in. Try again.");
      }
    } finally {
      setPending(false);
    }
  }

  function described(field: Field, fallback?: string) {
    return fields[field] ? `${field}-error` : fallback;
  }

  if (created) return (
    <div className="auth-created" role="status">
      <p>Account created. Sign in to open your drive.</p>
      <Link className="button button-primary" href={signIn}>Sign in <ArrowRight size={17} aria-hidden="true" /></Link>
    </div>
  );

  return (
    <form className="auth-form" onSubmit={submit} noValidate>
      {registration && <div className="field">
        <label htmlFor="displayName">Display name</label>
        <input id="displayName" name="displayName" autoComplete="name" placeholder="Alex Morgan" required maxLength={120}
          aria-invalid={Boolean(fields.displayName)} aria-describedby={described("displayName")} />
        {fields.displayName && <p className="field-error" id="displayName-error">{fields.displayName}</p>}
      </div>}
      <div className="field">
        <label htmlFor="email">Email address</label>
        <input id="email" name="email" type="email" autoComplete="email" placeholder="alex@example.com" required maxLength={254}
          aria-invalid={Boolean(fields.email)} aria-describedby={described("email")} />
        {fields.email && <p className="field-error" id="email-error">{fields.email}</p>}
      </div>
      <div className="field">
        <label htmlFor="password">Password</label>
        <div className="password-field">
          <input id="password" name="password" type={visible ? "text" : "password"} required maxLength={128}
            autoComplete={registration ? "new-password" : "current-password"}
            aria-invalid={Boolean(fields.password)} aria-describedby={described("password", registration ? "password-help" : undefined)} />
          <button className="icon-button" type="button" onClick={() => showPassword(!visible)} aria-label={visible ? "Hide password" : "Show password"}>
            {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
          </button>
        </div>
        {fields.password ? <p className="field-error" id="password-error">{fields.password}</p> : registration && <p id="password-help">Use at least 12 characters.</p>}
      </div>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <button className="button button-primary auth-submit" type="submit" disabled={pending}>
        {pending ? (registration ? "Creating account…" : "Signing in…") : registration ? "Create account" : "Sign in"}
        <ArrowRight size={17} aria-hidden="true" />
      </button>
      <p className="auth-switch">
        {registration ? "Already have an account?" : "New to CloudVault?"}{" "}
        <Link href={registration ? signIn : register}>{registration ? "Sign in" : "Create an account"}</Link>
      </p>
    </form>
  );
}
