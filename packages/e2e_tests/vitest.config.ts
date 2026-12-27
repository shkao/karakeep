/// <reference types="vitest" />

import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";

const sharedProject = {
  plugins: [tsconfigPaths({ skip: (dir) => dir === ".claude" })],
  test: {
    alias: {
      "@/*": "./*",
    },
    testTimeout: 60000,
    // Upstream's default of 5 needs its 8-vCPU runner. On GitHub's 4 vCPUs the
    // concurrent crawls queue for so long that tests time out.
    maxConcurrency: 2,
    env: {
      NEXTAUTH_SECRET: "secret",
    },
  },
};

// https://vitejs.dev/config/
export default defineConfig({
  test: {
    globalSetup: ["./setup/startContainers.ts", "./setup/seed.ts"],
    teardownTimeout: 30000,
    maxWorkers: 4,
    projects: [
      {
        ...sharedProject,
        test: {
          ...sharedProject.test,
          name: "e2e",
          include: ["tests/**/*.test.ts"],
          exclude: [
            "tests/extension/**/*.test.ts",
            // Needs video downloads. The CLI's --exclude doesn't reach projects.
            ...(process.env.E2E_VIDEO_DOWNLOAD === "false"
              ? ["tests/workers/video.test.ts"]
              : []),
          ],
        },
      },
      {
        ...sharedProject,
        test: {
          ...sharedProject.test,
          name: "extension",
          include: ["tests/extension/**/*.test.ts"],
          globalSetup: ["./setup/buildExtension.ts"],
        },
      },
    ],
  },
});
