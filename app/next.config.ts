import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // A server and only the dependencies it traces, rather than the whole
  // node_modules: the image ships what runs and nothing else.
  output: "standalone",
  // No image optimiser: it would need sharp, whose native library is LGPL-3.0,
  // and the console has no images that want it. See pnpm-workspace.yaml.
  images: { unoptimized: true },
};

export default nextConfig;
