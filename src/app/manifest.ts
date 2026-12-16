import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "ReelRoom",
    short_name: "ReelRoom",
    description: "Watch reels together with friends.",
    start_url: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#0e0f13",
    theme_color: "#0e0f13",
    icons: [
      { src: "/icons/192", sizes: "192x192", type: "image/png" },
      { src: "/icons/512", sizes: "512x512", type: "image/png" },
      { src: "/icons/512", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
