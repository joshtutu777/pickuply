import "server-only";

import {
  driverTermsEffective,
  driverTermsSections,
  driverTermsTitle,
  driverTermsVersion,
} from "@/lib/legal/driver-terms";
import {
  matchDriverTerms,
  parseCurrentDriverTerms,
  placeholderDriverTerms,
  type DriverTermsDocument,
  type LoadedDriverTerms,
} from "@/lib/legal/driver-terms-version";
import { createClient } from "@/lib/supabase/server";

// Server only. A document leaves this file only when the database says it is current,
// so an unpublished draft is never sent to the browser.
const documents: DriverTermsDocument[] = [
  placeholderDriverTerms,
  {
    kind: "full",
    version: driverTermsVersion,
    title: driverTermsTitle,
    effective: driverTermsEffective,
    sections: driverTermsSections,
  },
];

/** The current Driver Terms. Returns null when they cannot be read. */
export async function loadDriverTerms(): Promise<LoadedDriverTerms | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("current_driver_terms");
  const current = error ? null : parseCurrentDriverTerms(data);
  if (!current) {
    console.error("Driver Terms could not be loaded", error?.code ?? "no current version");
    return null;
  }
  const document = matchDriverTerms(current, documents);
  if (!document) console.error("No matching Driver Terms document for", current.version);
  return { current, document };
}
