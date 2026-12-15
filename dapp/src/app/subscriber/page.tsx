"use client";
import dynamic from "next/dynamic";
const SubscriberPortal = dynamic(() => import("@/components/SubscriberPortal"), { ssr: false });
export default function Page() {
  return <SubscriberPortal />;
}
