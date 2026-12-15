"use client";
import dynamic from "next/dynamic";
const ProviderDashboard = dynamic(() => import("@/components/ProviderDashboard"), { ssr: false });
export default function Page() {
  return <ProviderDashboard />;
}
