import type { Metadata } from "next";
import { Suspense } from "react";
import { HomeArticles } from "@/components/blog/home-articles";
import { DeliveryCount } from "@/components/landing/delivery-count";
import { HomeDeliveryCount } from "@/components/landing/home-delivery-count";
import { LandingAccount, LandingAccountFallback } from "@/components/landing/landing-account";
import { LandingPage } from "@/components/landing/landing-page";
import { verifiedDeliveryBaseline } from "@/lib/marketing/delivery-count";

export const metadata: Metadata = {
  title: { absolute: "Pickuply — Say yes to the deal" },
  description: "Arrange local pickups, deliveries, free-item pickups and junk hauling with Pickuply in Georgia.",
};

export default function HomePage() {
  return (
    <LandingPage
      account={
        <Suspense fallback={<LandingAccountFallback />}>
          <LandingAccount />
        </Suspense>
      }
      blog={
        <Suspense fallback={null}>
          <HomeArticles />
        </Suspense>
      }
      proof={
        <Suspense fallback={<DeliveryCount total={verifiedDeliveryBaseline} />}>
          <HomeDeliveryCount />
        </Suspense>
      }
    />
  );
}
