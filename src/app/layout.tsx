import type { Metadata, Viewport } from "next";
import { RegisterSW } from "@/components/RegisterSW";
import { UpdateNotice } from "@/components/UpdateNotice";
import { JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

// Self-hosted at build time by next/font (no request to Google from visitors' browsers).
const sans = Plus_Jakarta_Sans({ subsets: ["latin"], weight: ["400", "500", "600", "700", "800"], display: "swap", variable: "--font-sans" });
const mono = JetBrains_Mono({ subsets: ["latin"], weight: ["500", "600"], display: "swap", variable: "--font-mono" });

export const metadata: Metadata = {
  title: "ReelRoom",
  description: "Watch reels together with friends: screen share, cameras and your own sound mix.",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "ReelRoom", statusBarStyle: "black-translucent" },
  icons: { icon: "/icons/192", apple: "/icons/180" },
};

export const viewport: Viewport = {
  themeColor: "#0b0a10",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        {children}
        <RegisterSW />
        <UpdateNotice />
      </body>
    </html>
  );
}
