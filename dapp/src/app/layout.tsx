import "./globals.css";
import type { ReactNode } from "react";
import Link from "next/link";
import { Providers } from "./providers";

export const metadata = { title: "Subscription Vault — Cardano Preprod", description: "Thu phí thuê bao định kỳ & thẻ hội viên động CIP-68" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="vi">
      <body>
        <nav className="nav">
          <Link href="/" className="brand">🔐 Subscription Vault</Link>
          <Link href="/subscriber">Cổng Khách hàng</Link>
          <Link href="/provider">Nhà cung cấp</Link>
          <span className="net">Preprod</span>
        </nav>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
