export function leaseFailureClaim(error: { code?: string; message?: string }): "held" | "unavailable" {
  const message = (error.message ?? "").toLowerCase();
  const missing =
    error.code === "PGRST202" ||
    error.code === "42883" ||
    message.includes("claim_scheduler_lease") ||
    message.includes("could not find the function") ||
    message.includes("schema cache");
  return missing ? "unavailable" : "held";
}
