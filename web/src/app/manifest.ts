import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "MonteCarlo Ledger",
    short_name: "MonteCarlo",
    description: "A local-first workspace for cash, upcoming bills, and financial decisions.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#091a36",
    theme_color: "#091a36",
    icons: [
      { src: "/app-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/app-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}
