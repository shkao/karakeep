import { describe, expect, it } from "vitest";

import {
  normalizeBrowserUserAgent,
  readBytesPrefix,
  userAgentForUrl,
} from "./crawlerUtils";

describe("normalizeBrowserUserAgent", () => {
  it("drops the headless marker and reduces the version", () => {
    expect(
      normalizeBrowserUserAgent(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/154.0.8037.57 Safari/537.36",
      ),
    ).toBe(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36",
    );
  });

  it("reduces the full version that headless-shell reports", () => {
    expect(
      normalizeBrowserUserAgent(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.7922.47 Safari/537.36",
      ),
    ).toBe(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36",
    );
  });

  it("keeps an already reduced user agent and its platform unchanged", () => {
    const ua =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36";
    expect(normalizeBrowserUserAgent(ua)).toBe(ua);
  });
});

describe("userAgentForUrl", () => {
  const linuxUa =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36";
  const wechat = "https://mp.weixin.qq.com/s/Rm0S4SyZolXMjUGBMb7MsA";

  it("swaps a Linux platform for Windows on WeChat articles", () => {
    expect(userAgentForUrl(wechat, linuxUa)).toBe(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36",
    );
  });

  it("gives WeChat a Windows Chrome user agent when none is set", () => {
    expect(userAgentForUrl(wechat, undefined)).toMatch(
      /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\).* Chrome\//,
    );
  });

  it("leaves other hosts and unparsable urls alone", () => {
    expect(userAgentForUrl("https://example.com/a", linuxUa)).toBe(linuxUa);
    expect(userAgentForUrl("https://example.com/a", undefined)).toBeUndefined();
    expect(userAgentForUrl("not a url", linuxUa)).toBe(linuxUa);
  });
});

describe("readBytesPrefix", () => {
  const readText = async (
    body: AsyncIterable<Uint8Array> | null,
    maxBytes: number,
  ) => new TextDecoder().decode(await readBytesPrefix(body, maxBytes));

  async function* chunks(...parts: string[]) {
    for (const part of parts) {
      yield new TextEncoder().encode(part);
    }
  }

  it("returns the whole body when it fits", async () => {
    expect(await readText(chunks("<head>", "</head>"), 100)).toBe(
      "<head></head>",
    );
  });

  it("keeps the first maxBytes of a larger body instead of failing", async () => {
    expect(await readText(chunks("abcd", "efgh", "ijkl"), 6)).toBe("abcdef");
  });

  it("returns an empty string for a missing body", async () => {
    expect(await readText(null, 10)).toBe("");
  });
});
