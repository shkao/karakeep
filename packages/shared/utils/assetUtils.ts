import type { ZAssetType } from "../types/bookmarks";

export function getAssetUrl(assetId: string, options?: { download: boolean }) {
  return `/api/assets/${assetId}${options?.download ? "?download=1" : ""}`;
}

export function resolveArticleImageUrls(
  html: string,
  imageIds: string[],
  getUrl: (id: string) => string,
): string {
  const allowedIds = new Set(imageIds);
  return html.replace(
    /(<img\b(?:[^">]|"[^"]*")*?\ssrc=")\/api\/assets\/([\w-]+)(")/g,
    (match, prefix: string, id: string, suffix: string) =>
      allowedIds.has(id)
        ? `${prefix}${getUrl(id).replace(/&/g, "&amp;")}${suffix}`
        : match,
  );
}

export function humanFriendlyNameForAssertType(type: ZAssetType) {
  const map: Record<ZAssetType, string> = {
    screenshot: "Screenshot",
    pdf: "PDF",
    assetScreenshot: "Asset Screenshot",
    fullPageArchive: "Full Page Archive",
    precrawledArchive: "Precrawled Archive",
    bannerImage: "Banner Image",
    articleImage: "Article Image",
    video: "Video",
    bookmarkAsset: "Bookmark Asset",
    linkHtmlContent: "HTML Content",
    userUploaded: "User Uploaded File",
    avatar: "Avatar",
    unknown: "Unknown",
  };
  return map[type];
}
