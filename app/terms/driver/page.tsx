import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { LegalDocument } from "@/components/legal-document";
import { LoadingMain } from "@/components/loading-main";
import { PlaceholderPage } from "@/components/placeholder-page";
import { loadDriverTerms } from "@/lib/legal/driver-terms-server";
import { driverTermsUnavailable, placeholderDescription } from "@/lib/legal/driver-terms-version";

export const metadata: Metadata = {
  title: "Driver Terms",
};

export default function DriverTermsPage() {
  return (
    <Suspense fallback={<LoadingMain />}>
      <DriverTermsContent />
    </Suspense>
  );
}

async function DriverTermsContent() {
  // Read the current version on every request.
  await connection();
  const terms = await loadDriverTerms();
  const document = terms?.document;

  if (!terms || !document) {
    return (
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center px-5 py-14">
        <h1 className="font-display text-4xl font-semibold tracking-tight text-ink">Driver Terms</h1>
        <p role="alert" className="mt-4 text-lg leading-relaxed text-danger">
          {driverTermsUnavailable}
        </p>
        <Link href="/" className="mt-6 inline-flex min-h-12 items-center font-semibold text-brand">
          Back to Pickuply
        </Link>
      </main>
    );
  }

  if (document.kind === "placeholder") {
    return (
      <PlaceholderPage
        eyebrow="Placeholder"
        title={document.title}
        description={placeholderDescription(terms.current.version, document.body)}
      />
    );
  }

  return <LegalDocument title={document.title} effective={document.effective} sections={document.sections} />;
}
