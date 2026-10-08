import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // No image optimiser: it would need sharp, whose native library is LGPL-3.0,
  // and the console has no images that want it. See pnpm-workspace.yaml.
  images: { unoptimized: true },
};

export default nextConfig;
