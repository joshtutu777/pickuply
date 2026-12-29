import { noGuaranteeLine } from "./prelaunch";

/** prelaunch is the name of a market that has not launched, when the driver is waiting on one. */
export function applicationStatusCopy(status: string | null, prelaunch: string | null = null): { title: string; body: string } | null {
  if (prelaunch && (status === "pending_review" || status === "applied")) {
    return {
      title: "Application submitted",
      body: `Thanks for applying to join our driver network in ${prelaunch}. We haven't launched there yet. We'll review applications as we prepare for launch. ${noGuaranteeLine}`,
    };
  }
  if (prelaunch && (status === "active" || status === "approved_new")) {
    return {
      title: `Approved for ${prelaunch}`,
      body: `You're approved to join our driver network in ${prelaunch}. We haven't launched there yet, so there are no jobs to take for now. ${noGuaranteeLine}`,
    };
  }
  if (status === "pending_review" || status === "applied") {
    return {
      title: "Application submitted",
      body: "We'll review it and contact you. Finish the Get Ready to Drive checklist while you wait.",
    };
  }
  if (status === "paused") {
    return {
      title: "Driving is paused",
      body: "You cannot take jobs until Pickuply turns driving back on.",
    };
  }
  if (status === "removed") {
    return {
      title: "Application closed",
      body: "This application was closed. You can submit it again if something changed.",
    };
  }
  return null;
}
