import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // A server and only the dependencies it traces, rather than the whole
  // node_modules: the image ships what runs and nothing else.
  output: "standalone",
  // No image optimiser: it would need sharp, whose native library is LGPL-3.0,
  // and the console has no images that want it. See pnpm-workspace.yaml.
  images: { unoptimized: true },
  // One less thing telling a scanner what to look up; caddy already drops
  // `Server`.
  poweredByHeader: false,
  // On every answer, pages and BFF alike. Keycloak sets these for its own
  // pages only, and the console is the page an operator acts from: never
  // framed (SameSite=Lax does not stop a sibling subdomain framing it), never
  // sniffed into another type, and never naming itself to the sites it links.
  // `same-origin` rather than `no-referrer`: both send other sites nothing,
  // but under `no-referrer` a form posted to the console itself carries
  // `Origin: null`, and the sign-out, a form POST that refuses any Origin but
  // the console's, refused every one.
  // The pages as they were before the console became four products: each old
  // address, and any bookmark of it, lands where that page lives now. Query
  // strings (a filter, a tab, a realm) pass through.
  redirects() {
    return [
      { source: "/dashboard", destination: "/overview", permanent: true },
      { source: "/nodes", destination: "/protect/machines", permanent: true },
      { source: "/realms", destination: "/protect/realms", permanent: true },
      { source: "/realms/:realmId", destination: "/protect/realms/:realmId", permanent: true },
      { source: "/telemetry", destination: "/protect/telemetry", permanent: true },
      { source: "/renewals", destination: "/protect/renewals", permanent: true },
      { source: "/inventory", destination: "/discover/inventory", permanent: true },
      { source: "/accounts", destination: "/manage/people", permanent: true },
      { source: "/certificates", destination: "/manage/certificates", permanent: true },
      // The TLS endpoints were a tab of Certificates; they are Discover's page now.
      {
        source: "/manage/certificates",
        has: [{ type: "query", key: "tab", value: "endpoints" }],
        destination: "/discover/endpoints",
        permanent: true,
      },
      // So were the authorities, which are Manage's own page now.
      {
        source: "/manage/certificates",
        has: [{ type: "query", key: "tab", value: "authorities" }],
        destination: "/manage/authorities",
        permanent: true,
      },
    ];
  },
  headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
