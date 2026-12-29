"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, Camera, CheckCircle, IdCard, Map, MapPin, Truck, Upload, User } from "lucide-react";
import { CoverageEditor } from "@/components/driver/coverage-editor";
import { HomeZipField, useHomeZip } from "@/components/driver/home-zip-field";
import { HomeZipPrelaunchNotice } from "@/components/driver/prelaunch-notice";
import { emptyPlace, type PlaceValue } from "@/components/maps/place-field";
import { TextField } from "@/components/request/fields";
import { saveDriverPlace } from "@/lib/maps/save-places";
import { cleanZip, homeLocationError } from "@/lib/driver/home-zip";
import { coveragePayload, defaultCoverage, hasCoverage, type CoverageDraft } from "@/lib/driver/coverage";
import { validateFullName } from "@/lib/auth/name";
import { driverApplyEmailError } from "@/lib/validation/email";
import { internalLeadAllowed, pushTrackingEvent } from "@/components/analytics/analytics-root";
import { attachDriverAttribution } from "@/lib/analytics/lead-collect";
import { recordFunnel } from "@/lib/funnel";
import { PhotoField } from "@/components/photos/photo-field";
import { createClient } from "@/lib/supabase/client";
import { assertPreparedJpeg } from "@/lib/photos";

const vehicles = [
  { id: "pickup", label: "Pickup" },
  { id: "van", label: "Van" },
  { id: "suv", label: "SUV" },
  { id: "car", label: "Car" },
  { id: "box_truck", label: "Box truck" },
  { id: "trailer", label: "Trailer" },
] as const;

const controlClass =
  "mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper-raised px-4 text-base text-ink";

async function uploadDoc(userId: string, name: "profile" | "license", file: File): Promise<string> {
  await assertPreparedJpeg(file);
  const path = `${userId}/${name}.jpg`;
  const supabase = createClient();
  const { error } = await supabase.storage.from("driver-docs").upload(path, file, {
    upsert: true,
    contentType: "image/jpeg",
  });
  if (error) throw new Error("We couldn't upload that photo. Try again.");
  return path;
}

export function QuickApplyForm({
  userId,
  termsVersion,
  defaultName = "",
  defaultEmail = "",
  multiMarket = false,
}: {
  multiMarket?: boolean;
  userId: string;
  termsVersion: string;
  defaultName?: string;
  defaultEmail?: string;
}) {
  const router = useRouter();
  const [fullName, setFullName] = useState(defaultName);
  const [email, setEmail] = useState(defaultEmail);
  const [home, setHome] = useState<PlaceValue>(emptyPlace);
  const homeZip = useHomeZip(home.zip);
  const homeCity = homeZip.result.kind === "ok" ? homeZip.result.city : "";
  const [coverage, setCoverage] = useState<CoverageDraft>(defaultCoverage);
  const [vehicleType, setVehicleType] = useState("pickup");
  const [serviceLevel, setServiceLevel] = useState("light");
  const [licenseExpires, setLicenseExpires] = useState("");
  const [contactOk, setContactOk] = useState(false);
  const [termsOk, setTermsOk] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [profileFile, setProfileFile] = useState<File | null>(null);
  const [licenseFile, setLicenseFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    void recordFunnel({ event: "driver_apply_started", step: "apply" });
  }, []);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!validateFullName(fullName)) {
      setError("Enter your full name.");
      return;
    }
    const emailProblem = driverApplyEmailError(email);
    if (emailProblem) {
      setError(emailProblem);
      return;
    }
    const addressError = homeLocationError(homeZip.result, home);
    if (addressError) {
      setError(addressError);
      return;
    }
    if (coverage.forZip !== cleanZip(home.zip)) {
      setError("Your area choices aren't ready yet. Check Areas I cover and try again.");
      return;
    }
    if (!hasCoverage(coverage)) {
      setError("Choose at least one area you cover.");
      return;
    }
    if (!profileFile || !licenseFile) {
      setError("Add a profile photo and a photo of your license.");
      return;
    }
    if (!contactOk) {
      setError("Agree to be contacted about this application.");
      return;
    }
    if (!termsOk) {
      setError("Agree to the Pickuply Driver Terms.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      setProgress("Uploading profile photo");
      const photoPath = await uploadDoc(userId, "profile", profileFile);
      setProgress("Uploading license photo");
      const licensePath = await uploadDoc(userId, "license", licenseFile);
      setProgress("Saving application");
      const { error: saveError } = await createClient().rpc("submit_quick_application", {
        payload: {
          full_name: fullName.trim(),
          email: email.trim(),
          home_city: homeCity,
          home_zip: cleanZip(home.zip),
          coverage: coveragePayload(coverage),
          vehicle_type: vehicleType,
          service_level: serviceLevel,
          photo_path: photoPath,
          license_path: licensePath,
          license_expires: licenseExpires,
          contact_ok: "true",
          terms_ok: "true",
          terms_version: termsVersion,
        },
      });
      if (saveError) throw new Error(saveError.message);
      if (internalLeadAllowed()) await attachDriverAttribution();
      const placeError = await saveDriverPlace({ ...home, city: homeCity, zip: cleanZip(home.zip) });
      if (placeError) throw new Error(placeError);
      void recordFunnel({ event: "driver_submitted", step: "submitted" });
      pushTrackingEvent("driver_application_submitted", "driver_application_submitted");
      router.push("/driver?saved=applied");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "We couldn't submit the application.");
      setProgress(null);
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-6 space-y-4">
      <TextField name="fullName" label="Your name" value={fullName} onChange={setFullName} autoComplete="name" />
      <TextField
        name="driverEmail"
        label="Email address"
        type="email"
        inputMode="email"
        autoComplete="email"
        required
        hint="For booking updates and receipts."
        value={email}
        onChange={setEmail}
      />
      <div className="flex items-center gap-2 text-base font-semibold text-ink">
        <MapPin aria-hidden="true" className="size-5 text-brand" />
        Home address
      </div>
      <HomeZipField value={home} onChange={setHome} result={homeZip.result} onRetry={homeZip.retry} multiMarket={multiMarket} />
      {multiMarket && homeZip.result.kind === "ok" ? <HomeZipPrelaunchNotice zip={homeZip.result.zip} /> : null}
      <fieldset className="space-y-3 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
        <legend className="flex items-center gap-2 text-base font-semibold text-ink">
          <Map aria-hidden="true" className="size-5 text-brand" />
          Areas I cover
        </legend>
        <CoverageEditor value={coverage} onChange={setCoverage} homeZip={homeZip.result.kind === "ok" ? homeZip.result.zip : ""} />
      </fieldset>
      <label className="block text-base font-semibold text-ink" htmlFor="vehicleType">
        <span className="inline-flex items-center gap-2">
          <Truck aria-hidden="true" className="size-5 text-brand" />
          Vehicle type
        </span>
        <select id="vehicleType" className={controlClass} value={vehicleType} onChange={(event) => setVehicleType(event.target.value)}>
          {vehicles.map((vehicle) => (
            <option key={vehicle.id} value={vehicle.id}>
              {vehicle.label}
            </option>
          ))}
        </select>
      </label>
      <fieldset>
        <legend className="text-base font-semibold text-ink">What can you haul?</legend>
        <label className="mt-2 flex min-h-12 items-center gap-3">
          <input type="radio" name="serviceLevel" value="light" checked={serviceLevel === "light"} onChange={() => setServiceLevel("light")} />
          Light load
        </label>
        <label className="flex min-h-12 items-center gap-3">
          <input type="radio" name="serviceLevel" value="full" checked={serviceLevel === "full"} onChange={() => setServiceLevel("full")} />
          Full service
        </label>
      </fieldset>
      <PhotoField
        id="profilePhoto"
        use="photo"
        label={
          <span className="inline-flex items-center gap-2">
            <User aria-hidden="true" className="size-5 text-brand" />
            <Camera aria-hidden="true" className="size-5 text-brand" />
            Profile photo
          </span>
        }
        onPhotos={(files) => setProfileFile(files[0] ?? null)}
      />
      <PhotoField
        id="licensePhoto"
        use="document"
        label={
          <span className="inline-flex items-center gap-2">
            <IdCard aria-hidden="true" className="size-5 text-brand" />
            <Camera aria-hidden="true" className="size-5 text-brand" />
            Driver license photo
          </span>
        }
        onPhotos={(files) => setLicenseFile(files[0] ?? null)}
      />
      <label className="block text-base font-semibold text-ink" htmlFor="licenseExpires">
        License expiration
        <input id="licenseExpires" type="date" required value={licenseExpires} onChange={(event) => setLicenseExpires(event.target.value)} className={controlClass} />
      </label>
      <label className="flex min-h-12 items-start gap-3 text-base">
        <input type="checkbox" checked={contactOk} onChange={(event) => setContactOk(event.target.checked)} />
        Pickuply can contact me about this application.
      </label>
      <label className="flex min-h-12 items-start gap-3 text-base">
        <input type="checkbox" checked={termsOk} onChange={(event) => setTermsOk(event.target.checked)} />
        <span>
          I agree to the <Link href="/terms/driver" className="font-semibold text-brand">Pickuply Driver Terms</Link>.
        </span>
      </label>
      {progress ? (
        <p className="inline-flex items-center gap-2 text-base text-ink">
          <Upload aria-hidden="true" className="size-5 text-brand" />
          {progress}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="inline-flex items-center gap-2 text-base text-danger">
          <AlertCircle aria-hidden="true" className="size-5" />
          {error}
        </p>
      ) : null}
      {termsOk && contactOk && profileFile && licenseFile ? (
        <p className="inline-flex items-center gap-2 text-sm text-muted">
          <CheckCircle aria-hidden="true" className="size-5 text-brand" />
          Required photos and terms are ready.
        </p>
      ) : null}
      <button type="submit" disabled={pending} className="inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-white">
        Submit application
      </button>
    </form>
  );
}
