import { redirect } from "next/navigation";

/** The proxy already redirects "/"; this covers any path that bypasses it. */
export default function RootPage() {
  redirect("/dashboard");
}
