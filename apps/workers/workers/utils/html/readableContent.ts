// Readable content extraction and sanitization for the HTML parsing subprocess.
// Kept apart from the subprocess script so that it can load this module (with
// linkedom, jsdom, and Defuddle, which are slow to load) only when it needs it.
import { Readability } from "@mozilla/readability";
import { DefuddleClass } from "defuddle/node";
import DOMPurify from "dompurify";
import { JSDOM } from "jsdom";
import { parseHTML } from "linkedom";

import { IMAGE_ASSET_TYPES } from "@karakeep/shared/assetdb";

import { stripNonContentMarkupForDom } from "./htmlPreprocess";
import type { ReaderViewAssessment } from "./readerViewAssessment";
import { getSiteAdapters } from "./sites";
import {
  assessReaderViewFromExtracted,
  extractSourceDocumentSignals,
  unavailableReaderViewAssessment,
} from "./readerViewAssessment";

interface MutableDocumentShim {
  styleSheets?: unknown[];
  URL?: string;
  defaultView?: {
    getComputedStyle?: () => { display: string };
  } | null;
}

function attachDocumentUrls(
  document: Document,
  url: string,
  baseUri: string,
): void {
  const shim = document as unknown as MutableDocumentShim;
  shim.URL = url;
  Object.defineProperty(document, "documentURI", {
    value: url,
    configurable: true,
  });
  Object.defineProperty(document, "baseURI", {
    value: baseUri,
    configurable: true,
  });
}

/**
 * Parses HTML with linkedom (Defuddle's default Node DOM — significantly
 * faster and lighter than JSDOM on large pages) and applies the minimal DOM
 * shims expected by Defuddle and Readability.
 */
function parseSourceDocument(html: string, url: string): Document {
  let { document } = parseHTML(html);
  // Unlike JSDOM, linkedom doesn't synthesize `<html>`/`<body>` wrappers for
  // fragments or empty strings, and leaves omitted-`<body>` or post-`</body>`
  // content as direct children of `<html>` (which breaks Defuddle and causes
  // Readability's `BODY` ancestor walk to throw). Ensure we always have an
  // `<html>` root with every non-`<head>` child inside `<body>`.
  if (document.documentElement?.tagName !== "HTML") {
    const wrapped = /<body[\s>/]/i.test(html)
      ? `<!doctype html><html>${html}</html>`
      : `<!doctype html><html><head></head><body>${html}</body></html>`;
    ({ document } = parseHTML(wrapped));
  }
  const root = document.documentElement;
  if (root) {
    const existingContainer = Array.from(root.children).find(
      (el) => el.tagName === "BODY" || el.tagName === "FRAMESET",
    );
    if (!existingContainer || existingContainer.tagName === "BODY") {
      let body = existingContainer ?? null;
      const firstBodyChild = body?.firstChild ?? null;
      let seenBody = false;
      for (const child of Array.from(root.childNodes)) {
        if (child === body) {
          seenBody = true;
          continue;
        }
        if (child.nodeType === 1 && (child as Element).tagName === "HEAD") {
          continue;
        }
        if (body && child.nodeType === 3 && !(child.textContent ?? "").trim()) {
          continue;
        }
        if (!body) {
          body = document.createElement("body");
          root.appendChild(body);
        }
        if (!seenBody && firstBodyChild) {
          body.insertBefore(child, firstBodyChild);
        } else {
          body.appendChild(child);
        }
      }
      if (!body) {
        root.appendChild(document.createElement("body"));
      }
    }
  }

  const doc = document as unknown as Document;
  const shim = document as unknown as MutableDocumentShim;
  if (!shim.styleSheets) {
    shim.styleSheets = [];
  }
  if (shim.defaultView && !shim.defaultView.getComputedStyle) {
    shim.defaultView.getComputedStyle = () => ({ display: "" });
  }

  let baseUri = url;
  const baseHref = doc.querySelector("base[href]")?.getAttribute("href");
  if (baseHref) {
    try {
      baseUri = new URL(baseHref, url).href;
    } catch {
      // Ignore invalid <base href> values and keep the page URL.
    }
  }
  attachDocumentUrls(doc, url, baseUri);
  return doc;
}

/**
 * Many sites use custom data-* attributes for lazy loading images instead of the
 * standard `src` attribute (e.g. WeChat's data-src, data-actualsrc, data-srv, or
 * the common data-original / data-lazy patterns used by jQuery plugins).
 *
 * Defuddle and DOMPurify both operate on the DOM, so images with no `src` are
 * either ignored or their placeholders are stripped.  We normalise these attributes
 * to `src` *before* passing the document to Defuddle so that the extracted
 * article retains the actual image URLs.
 */
const LAZY_SRC_ATTRS = [
  "data-src",
  "data-actualsrc",
  "data-srv",
  "data-original",
  "data-lazy",
  "data-lazyload",
  "data-img-src",
  "data-url",
];

const PLACEHOLDER_MAX_LENGTH = 200;
const PLACEHOLDER_PREFIX_GIF = "data:image/gif";
const PLACEHOLDER_PREFIX_PNG = "data:image/png";

function isWhitespaceCode(code: number): boolean {
  return (
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 11 ||
    code === 12 ||
    code === 13 ||
    code === 0xa0 ||
    code === 0xfeff
  );
}

function isPlaceholderDataImage(src: string): boolean {
  // Tiny data-URI images are commonly used as lazy-load placeholders. Do not
  // treat every data:image/gif as a placeholder: SingleFile and some sites
  // inline real GIF assets as data URIs, and replacing those with a lazy
  // attribute URL makes the saved reader content depend on the remote image.
  // 200 chars is a deliberately generous cutoff: a 1x1 transparent GIF/PNG
  // placeholder is only ~60-100 chars, while a real inlined image is many KB,
  // so anything under this limit is safely a placeholder rather than an asset.
  //
  // Check prefix and non-whitespace length without copying `src`, so huge
  // inlined data URIs never allocate intermediate strings.
  const prefixLen = PLACEHOLDER_PREFIX_GIF.length;
  let nonWsCount = 0;
  let matchesGif = true;
  let matchesPng = true;

  for (let i = 0; i < src.length; i++) {
    const code = src.charCodeAt(i);
    if (isWhitespaceCode(code)) {
      continue;
    }
    if (nonWsCount < prefixLen) {
      const lower = code >= 65 && code <= 90 ? code + 32 : code;
      if (
        matchesGif &&
        lower !== PLACEHOLDER_PREFIX_GIF.charCodeAt(nonWsCount)
      ) {
        matchesGif = false;
      }
      if (
        matchesPng &&
        lower !== PLACEHOLDER_PREFIX_PNG.charCodeAt(nonWsCount)
      ) {
        matchesPng = false;
      }
      if (!matchesGif && !matchesPng) {
        return false;
      }
    }
    nonWsCount++;
    if (nonWsCount > PLACEHOLDER_MAX_LENGTH) {
      return false;
    }
  }

  return nonWsCount >= prefixLen && (matchesGif || matchesPng);
}

function normalizeLazyLoadImages(document: Document): void {
  const images = document.querySelectorAll("img");
  for (const img of images) {
    // Only fill in src if it is absent or a known tiny placeholder. Real
    // inlined GIF/PNG data URIs must be preserved so archived content keeps
    // the saved image rather than falling back to a remote lazy-load URL.
    const currentSrc = img.getAttribute("src") ?? "";
    const needsSrc =
      !currentSrc || currentSrc === "#" || isPlaceholderDataImage(currentSrc);

    if (!needsSrc) {
      continue;
    }

    for (const attr of LAZY_SRC_ATTRS) {
      const value = img.getAttribute(attr);
      if (value && value.trim() && !value.startsWith("data:")) {
        img.setAttribute("src", value.trim());
        break;
      }
    }
  }
}

function preserveArticleFigures(document: Document): void {
  // Readability assigns negative weight to classes containing "media".
  // Semantic image blocks inside an article can use that class too, so give
  // those blocks positive article weight without changing unrelated media.
  for (const block of document.querySelectorAll(
    'article [data-type="image"]',
  )) {
    if (block.querySelector("figure img")) {
      block.classList.add("article-content");
    }
  }
}

// The crawler can only store picture sources in these formats, so an AVIF or
// similar source must not replace the img's own src.
function isCapturableSource(source: Element): boolean {
  const type = source.getAttribute("type");
  if (type) {
    return IMAGE_ASSET_TYPES.has(type.trim().toLowerCase());
  }
  const url = source.getAttribute("srcset")?.trim().split(/\s/)[0] ?? "";
  return /\.(gif|jpe?g|png|webp)$/i.test(url.split(/[?#]/)[0]);
}

function normalizeResponsiveImages(document: Document): void {
  for (const image of document.querySelectorAll("img")) {
    const src = image.getAttribute("src") ?? "";
    if (src.startsWith("data:") && !isPlaceholderDataImage(src)) {
      continue;
    }
    const srcset =
      image.getAttribute("data-srcset") ??
      image.getAttribute("srcset") ??
      Array.from(image.closest("picture")?.querySelectorAll("source") ?? [])
        .find(isCapturableSource)
        ?.getAttribute("srcset");
    if (!srcset) {
      continue;
    }
    // Select the largest described image for storage; the saved img must not
    // depend on the reader's viewport or the original site's picture sources.
    const candidates = Array.from(
      srcset.matchAll(/(\S+)\s+(\d+(?:\.\d+)?)[wx](?:\s*,|\s*$)/g),
    ).sort((a, b) => Number(b[2]) - Number(a[2]));
    if (candidates[0]) {
      image.setAttribute("src", candidates[0][1]);
    }
  }
  // The normalized img src is the largest format the asset downloader can
  // save. Keep the extractors from replacing it with an unsupported picture
  // source.
  for (const source of document.querySelectorAll("picture source")) {
    source.remove();
  }
  for (const image of document.querySelectorAll("img")) {
    image.removeAttribute("srcset");
    image.removeAttribute("data-srcset");
  }
}

/**
 * Extracts the main content with Defuddle. Its async extractors (YouTube
 * transcripts, Reddit/X/Bilibili APIs, ...) stay disabled: they make their own
 * HTTP requests, which would bypass the crawler's proxy settings. The sync
 * parse() never calls them; the throwing fetch is a backstop in case a future
 * version adds a network call to the sync path.
 *
 * Defuddle clones `document` internally and never mutates the caller's tree.
 */
function runDefuddle(
  document: Document,
  url: string,
): { content: string | null; published: string | null } {
  const result = new DefuddleClass(document, {
    url,
    useAsync: false,
    fetch: () => {
      throw new Error("Defuddle attempted a network request");
    },
  }).parse();
  return {
    content: result.content || null,
    published: result.published || null,
  };
}

function runReadability(document: Document, url: string): string | null {
  const clone = document.cloneNode(true) as Document;
  attachDocumentUrls(clone, url, document.baseURI || url);
  const result = new Readability(clone).parse();
  return typeof result?.content === "string" ? result.content : null;
}

/**
 * Whether sanitized extractor output has anything a reader would see. Defuddle
 * never reports "nothing found": it falls back to serializing an empty
 * `<body>`/`<main>`, and its cleanup can strip everything from very small
 * pages (e.g. it removes trailing headings, so a page that is just an `<h1>`
 * comes back empty).
 */
function hasVisibleContent(root: HTMLElement): boolean {
  return (
    !!root.textContent?.trim() ||
    !!root.querySelector("img, picture, video, audio, iframe, svg")
  );
}

export function extractReadableContent(
  htmlContent: string,
  url: string,
  opts?: { alreadyPreprocessed?: boolean },
): {
  readableContent: { content: string } | null;
  readerViewAssessment: ReaderViewAssessment;
  /** The publish date Defuddle found in the page, unparsed. */
  published: string | null;
} {
  const domHtml = opts?.alreadyPreprocessed
    ? htmlContent
    : stripNonContentMarkupForDom(htmlContent);
  let sourceDocument: Document | null = parseSourceDocument(domHtml, url);
  // Keep JSDOM for DOMPurify sanitization so mXSS defenses rely on a full
  // HTML5 parser (only the smaller extracted article HTML passes through it).
  let purifyWindow: InstanceType<typeof JSDOM>["window"] | undefined;
  let purify: ReturnType<typeof DOMPurify> | undefined;

  try {
    normalizeLazyLoadImages(sourceDocument);
    normalizeResponsiveImages(sourceDocument);
    preserveArticleFigures(sourceDocument);
    for (const adapter of getSiteAdapters(url)) {
      adapter.prepareDocument?.(sourceDocument);
    }
    const sourceSignals = extractSourceDocumentSignals(sourceDocument);

    // Defuddle clones internally and leaves `sourceDocument` intact;
    // Readability mutates its input, so only the fallback clones the document.
    let published: string | null = null;
    const extractors: (() => string | null)[] = [
      () => {
        const result = runDefuddle(sourceDocument!, url);
        published = result.published;
        return result.content;
      },
      // Fallback for the rare pages where Defuddle extracts nothing.
      () => runReadability(sourceDocument!, url),
    ];

    let sanitizedBody: HTMLElement | null = null;
    for (let i = 0; i < extractors.length; i++) {
      const content = extractors[i]();
      if (i === extractors.length - 1) {
        // Last extractor finished; release the full source DOM before JSDOM
        // sanitization runs.
        sourceDocument = null;
      }
      if (content === null) {
        continue;
      }
      if (!purify) {
        purifyWindow = new JSDOM("").window;
        purify = DOMPurify(purifyWindow);
      }
      // RETURN_DOM parses and sanitizes in a single JSDOM pass, avoiding a
      // second full parse just to inspect visibility and assess reader view.
      const candidate = purify.sanitize(content, {
        RETURN_DOM: true,
      }) as HTMLElement | null;
      if (candidate && hasVisibleContent(candidate)) {
        sourceDocument = null;
        sanitizedBody = candidate;
        break;
      }
    }

    if (sanitizedBody === null) {
      return {
        readableContent: null,
        readerViewAssessment: unavailableReaderViewAssessment(),
        published,
      };
    }

    const readerViewAssessment = assessReaderViewFromExtracted(
      sourceSignals,
      sanitizedBody,
      url,
    );
    return {
      readableContent: { content: sanitizedBody.innerHTML },
      readerViewAssessment,
      published,
    };
  } finally {
    purifyWindow?.close();
  }
}

/**
 * Sanitizes readable content that a site adapter provided (e.g. from the
 * Reddit API), so that it goes through DOMPurify like extracted content.
 */
export function sanitizeProvidedContent(
  contentHtml: string,
  sourceHtml: string,
  url: string,
  opts?: { alreadyPreprocessed?: boolean },
): {
  readableContent: { content: string };
  readerViewAssessment: ReaderViewAssessment;
} {
  const domHtml = opts?.alreadyPreprocessed
    ? sourceHtml
    : stripNonContentMarkupForDom(sourceHtml);
  const sourceSignals = extractSourceDocumentSignals(
    parseSourceDocument(domHtml, url),
  );
  const purifyWindow = new JSDOM("").window;
  try {
    const sanitizedBody = DOMPurify(purifyWindow).sanitize(contentHtml, {
      RETURN_DOM: true,
    }) as HTMLElement | null;
    const readerViewAssessment = assessReaderViewFromExtracted(
      sourceSignals,
      sanitizedBody,
      url,
    );
    return {
      readableContent: { content: sanitizedBody?.innerHTML ?? "" },
      readerViewAssessment,
    };
  } finally {
    purifyWindow.close();
  }
}
