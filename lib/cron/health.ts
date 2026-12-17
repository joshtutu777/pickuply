/** The database timer can succeed when the site never ran the job. */
export function executionBehind(dispatchAt: string | null, executionAt: string | null): boolean {
  if (!dispatchAt) return false;
  if (!executionAt) return true;
  return new Date(executionAt).getTime() < new Date(dispatchAt).getTime() - 15_000;
}

export function schedulerStatusText(input: {
  dispatchAt: string | null;
  dispatchSucceeded: boolean | null;
  executionAt: string | null;
  executionSucceeded: boolean | null;
}): string {
  if (!input.dispatchAt && !input.executionAt) return "No run has been recorded.";
  if (input.dispatchAt && executionBehind(input.dispatchAt, input.executionAt)) {
    return input.dispatchSucceeded === false
      ? "The timer failed before the application ran."
      : "The timer fired, and the application did not finish.";
  }
  if (input.executionSucceeded === true) return "The application finished.";
  if (input.executionSucceeded === false) return "The application failed.";
  if (input.dispatchSucceeded === true) return "The timer fired.";
  return "No run has been recorded.";
}
