// Runtime-only owner policy: never enroll legacy local/FreeLLMAPI coding jobs.
// The older route implementations remain for isolated regression coverage, not
// as an inference fallback in the signed agent.
import { codingRouteApproved } from "./autopilot-coding-worker.js";

export function modelFabricOnlyCodingProjects(projects) {
  if (!Array.isArray(projects)) return [];
  return projects.filter(
    (project) =>
      project?.writable === true &&
      project.autopilotCodingWorker?.inferenceRoute ===
        "native-verified-free-cloud-only" &&
      codingRouteApproved(project.autopilotCodingWorker),
  );
}
