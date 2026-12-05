/** Only the host is shown in lists: the path or query of a receiver URL can carry a token. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "—";
  }
}
