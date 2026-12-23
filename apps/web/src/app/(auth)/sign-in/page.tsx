import type { Metadata } from "next";
import { AuthForm } from "../../../components/auth-form";

export const metadata: Metadata = { title: "Sign in" };

export default function SignInPage() {
  return <section className="auth-panel" aria-labelledby="auth-title">
    <h1 id="auth-title">Sign in to CloudVault</h1>
    <p className="auth-intro">Open your drive to find and organize your files.</p>
    <AuthForm />
  </section>;
}
