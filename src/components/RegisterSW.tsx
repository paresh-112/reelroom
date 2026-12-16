"use client";

import { useEffect } from "react";
import { installFakeMedia } from "@/lib/fakeMedia";

export function RegisterSW() {
  useEffect(() => {
    installFakeMedia(); // only when the URL has ?fake=1 (testing)
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);
  return null;
}
