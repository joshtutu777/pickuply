"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { TrackedLink } from "@/components/analytics/tracked-link";
import { driveHref } from "@/lib/marketing/service-area";
import type { MarketCampaignInput } from "@/lib/markets/status";

type DriveLinkProps = {
  markets: MarketCampaignInput[];
  tracked?: boolean;
  className: string;
  children: ReactNode;
};

function PlainDriveLink({ href, tracked, className, children }: Omit<DriveLinkProps, "markets"> & { href: string }) {
  if (tracked) {
    return (
      <TrackedLink href={href} event="homepage_driver_click" className={className}>
        {children}
      </TrackedLink>
    );
  }
  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}

function CampaignDriveLink({ markets, ...props }: DriveLinkProps) {
  const campaign = useSearchParams().get("utm_campaign");
  return <PlainDriveLink href={driveHref(markets, campaign)} {...props} />;
}

/** A link to /drive that carries a pre-launch campaign. The prerendered page links to /drive. */
export function DriveLink({ markets, ...props }: DriveLinkProps) {
  const plain = <PlainDriveLink href="/drive" {...props} />;
  if (markets.length === 0) return plain;
  return (
    <Suspense fallback={plain}>
      <CampaignDriveLink markets={markets} {...props} />
    </Suspense>
  );
}
