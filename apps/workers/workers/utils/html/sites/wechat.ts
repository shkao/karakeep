import type { SiteAdapter } from "./types";

export const wechat: SiteAdapter = {
  id: "wechat",
  humanOnlyInterstitials: {
    // Environment verification ("the environment is abnormal, complete the
    // verification to continue").
    // Matched on the page's template id and path, not the copy, so articles
    // quoting the message aren't flagged.
    bodyMarkers: ["secitptpage/verify", "wappoc_appmsgcaptcha"],
  },
};
