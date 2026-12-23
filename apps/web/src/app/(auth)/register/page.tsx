import type { Metadata } from "next";
import { AuthForm } from "../../../components/auth-form";

export const metadata: Metadata = { title: "Create an account" };

export default function RegisterPage() {
  return <section className="auth-panel" aria-labelledby="auth-title">
    <h1 id="auth-title">Create an account</h1>
    <p className="auth-intro">Set up a drive to store files and share folders.</p>
    <AuthForm registration />
  </section>;
}
