import type { Metadata } from "next";
import { Suspense } from "react";
import { HomeArticles } from "@/components/blog/home-articles";
import { DeliveryCount } from "@/components/landing/delivery-count";
import { HomeDeliveryCount } from "@/components/landing/home-delivery-count";
import { LandingAccount, LandingAccountFallback } from "@/components/landing/landing-account";
import { LandingPage } from "@/components/landing/landing-page";
import { verifiedDeliveryBaseline } from "@/lib/marketing/delivery-count";
import { serviceAreaCopy } from "@/lib/marketing/service-area";
import { loadServiceAreaMarkets } from "@/lib/marketing/service-area-load";

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: { absolute: "Pickuply — Say yes to the deal" },
    description: serviceAreaCopy(await loadServiceAreaMarkets()).description,
  };
}

export default async function HomePage() {
  // Cached, so the homepage stays prerendered.
  const markets = await loadServiceAreaMarkets();
  return (
    <LandingPage
      markets={markets}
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
