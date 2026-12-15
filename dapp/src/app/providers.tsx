"use client";
import dynamic from "next/dynamic";
import type { ReactNode } from "react";

// MeshJS chỉ chạy được trên trình duyệt (window.cardano, WASM) → tắt SSR.
const WalletProvider = dynamic(() => import("@/components/WalletProvider").then((m) => m.WalletProvider), { ssr: false });

export function Providers({ children }: { children: ReactNode }) {
  return <WalletProvider>{children}</WalletProvider>;
}
