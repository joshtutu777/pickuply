const privateDetails = "[private details removed]";

/**
 * Removes phone numbers, email addresses, street addresses, gate codes, and
 * unit numbers from text a driver can see before assignment.
 * The database function redact_listing_text is the enforcement. This helper
 * matches it so the screen and the tests use the same wording.
 */
export function redactListingText(value: string | null | undefined): string | null {
  const cleaned = (value ?? "")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gi, privateDetails)
    .replace(/(?:\+?1[\s.\-]*)?\(?\d{3}\)?[\s.\-]*\d{3}[\s.\-]*\d{4}/g, privateDetails)
    .replace(/(^|[^\d])(\d{3}[-.\s]\d{4})(?=[^\d]|$)/g, `$1${privateDetails}`)
    .replace(
      /\d{1,6}\s+[A-Za-z0-9.'#-]+(?:\s+[A-Za-z0-9.'#-]+){0,3}\s+(?:Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Boulevard|Blvd|Lane|Ln|Court|Ct|Way|Parkway|Pkwy|Circle|Cir|Trail|Trl|Place|Pl|Highway|Hwy)\.?(?=[^A-Za-z0-9]|$)/gi,
      privateDetails,
    )
    .replace(/\b(?:gate|door|entry|access)\s+code\s*[:#-]?\s*[A-Za-z0-9-]{2,}\b/gi, privateDetails)
    .replace(/\b(?:apt|apartment|unit|suite|ste)\.?\s*#?\s*\d[A-Za-z0-9-]{0,7}\b/gi, privateDetails)
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? cleaned : null;
}

export function listingDescription(value: string | null | undefined): string {
  return redactListingText(value) ?? "No item description";
}
