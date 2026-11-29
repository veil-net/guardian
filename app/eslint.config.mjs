import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // The data layer, as app/CLAUDE.md sets it out. Requests are made inline in
  // the queryFn and mutationFn of the hooks in hooks/ and nowhere else in the
  // browser, but a log's page, which lib/query.ts's recordQuery asks the same
  // for every log (its one fetch is let through where it is made); server
  // code (the BFF) makes its own.
  {
    files: ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}", "stores/**/*.{ts,tsx}"],
    ignores: ["app/api/**", "lib/server/**"],
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "fetch", message: "Make the request inline in a queryFn or mutationFn in hooks/." },
      ],
    },
  },
  // A query or mutation is always a hook in hooks/, never assembled in a component.
  {
    files: ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@tanstack/react-query",
              importNames: ["useQuery", "useQueries", "useMutation", "useQueryClient", "useInfiniteQuery", "useSuspenseQuery"],
              message: "Queries and mutations live in a hook in hooks/; import that hook.",
            },
            { name: "zustand/vanilla", message: "Stores are Zustand `create` stores in stores/." },
          ],
        },
      ],
    },
  },
  {
    files: ["hooks/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}", "stores/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [{ name: "zustand/vanilla", message: "Stores are Zustand `create` stores in stores/." }] },
      ],
    },
  },
  // Playwright fixtures hand their value on through a callback named `use`,
  // which the React hooks rule mistakes for React's `use`.
  {
    files: ["e2e/**/*.ts", "e2e-live/**/*.ts", "e2e-system/**/*.ts"],
    rules: { "react-hooks/rules-of-hooks": "off" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
