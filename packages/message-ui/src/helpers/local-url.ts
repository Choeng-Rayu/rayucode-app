/** A page served from this computer, such as a dev server the agent just started. */
export function isLocalhostBrowserUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return (
      (protocol === "http:" || protocol === "https:") &&
      (hostname === "localhost" ||
        hostname.endsWith(".localhost") ||
        hostname === "127.0.0.1" ||
        hostname === "0.0.0.0" ||
        hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

/** Servers print 0.0.0.0 as "listening everywhere"; browsers need a real host. */
export function toOpenableLocalUrl(url: string): string {
  return url.replace(/^(https?:\/\/)0\.0\.0\.0(?=[:/?#]|$)/i, "$1localhost");
}
