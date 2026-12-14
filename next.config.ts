import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: [
    "@prisma/client",
    "busboy",
    "ffmpeg-static",
    "ffprobe-static",
  ],
  images: {
    unoptimized: true,
  },
  outputFileTracingExcludes: {
    "*": [
      "./.clipforge-data/**/*",
      "./release/**/*",
      "./dist-standalone/**/*",
      "./dist-electron/**/*",
      "./resources/**/*",
      "./e2e/**/*",
      "./tests/**/*",
      "./playwright-report/**/*",
      "./node_modules/electron/**/*",
      "./node_modules/electron-builder/**/*",
      "./node_modules/@playwright/**/*",
      "./node_modules/playwright/**/*",
      "./node_modules/playwright-core/**/*",
      "./node_modules/typescript/**/*",
    ],
  },
};

export default nextConfig;
