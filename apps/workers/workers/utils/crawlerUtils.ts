export function truncateUrl(url: string): string {
  return url.length > 100 ? url.slice(0, 100) + "..." : url;
}

/**
 * Redact sensitive query parameters (e.g., tokens) from a URL for safe logging.
 */
export function redactUrlCredentials(url: string): string {
  try {
    const parsed = new URL(url);
    for (const key of parsed.searchParams.keys()) {
      parsed.searchParams.set(key, "REDACTED");
    }
    if (parsed.username) {
      parsed.username = "REDACTED";
    }
    if (parsed.password) {
      parsed.password = "REDACTED";
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * Normalize a Content-Type header by stripping parameters (e.g., charset)
 * and lowercasing the media type, so comparisons against supported types work.
 */
export function normalizeContentType(header: string | null): string | null {
  if (!header) {
    return null;
  }
  return header.split(";", 1)[0]!.trim().toLowerCase();
}

export function shouldRetryCrawlStatusCode(statusCode: number | null): boolean {
  if (statusCode === null) {
    return false;
  }
  return statusCode === 403 || statusCode === 429 || statusCode >= 500;
}

/**
 * Turns the browser's own user agent into the one a regular (non-headless)
 * Chrome of the same version and platform would send: drops the "Headless"
 * marker and applies Chrome's user-agent reduction (minor version zeroed).
 */
export function normalizeBrowserUserAgent(userAgent: string): string {
  return userAgent
    .replace("HeadlessChrome/", "Chrome/")
    .replace(/Chrome\/(\d+)\.[\d.]+/, "Chrome/$1.0.0.0");
}

// Hosts that answer a desktop-Linux user agent with a captcha page instead of
// the content. WeChat articles redirect "X11; Linux x86_64" (what every Linux
// Chrome reports) to /mp/wappoc_appmsgcaptcha but serve Windows and Mac.
const HOSTS_REJECTING_LINUX_UA = new Set(["mp.weixin.qq.com"]);
const WINDOWS_PLATFORM = "(Windows NT 10.0; Win64; x64)";
const WINDOWS_CHROME_UA = `Mozilla/5.0 ${WINDOWS_PLATFORM} AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36`;

/**
 * Returns the user agent to send to `url`: `userAgent` unchanged, except on
 * hosts that reject desktop Linux, where the platform is swapped for Windows
 * (or a Windows Chrome user agent is used when none is given).
 */
export function userAgentForUrl(
  url: string,
  userAgent: string | undefined,
): string | undefined {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return userAgent;
  }
  if (!HOSTS_REJECTING_LINUX_UA.has(host)) {
    return userAgent;
  }
  if (!userAgent) {
    return WINDOWS_CHROME_UA;
  }
  return userAgent.replace(/\(X11; Linux [^)]*\)/, WINDOWS_PLATFORM);
}

/**
 * Reads at most `maxBytes` of a response body as UTF-8 and drops the rest.
 * A larger page (WeChat articles run 3-4 MB) still yields its <head>, which
 * is all the metadata extraction needs.
 */
export async function readTextPrefix(
  body: AsyncIterable<Uint8Array> | null,
  maxBytes: number,
): Promise<string> {
  if (!body) {
    return "";
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of body) {
    const room = maxBytes - total;
    chunks.push(chunk.byteLength > room ? chunk.subarray(0, room) : chunk);
    total += Math.min(chunk.byteLength, room);
    if (total >= maxBytes) {
      break;
    }
  }
  // Breaking out of the loop destroys the stream, cancelling the download.
  return new TextDecoder().decode(Buffer.concat(chunks));
}
