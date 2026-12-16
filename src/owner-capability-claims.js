// Signed Owner Plan capability identifiers. Keep in exact order with Main
// Platform CodeBridgeOwnerCapabilityCatalog::ids(). This is an authenticated
// feature manifest, not an authorization to bypass per-project or OS gates.
export const OWNER_CAPABILITY_IDS = Object.freeze([
  "autonomous_ai_coding",
  "parallel_execution",
  "windows_desktop_automation",
  "windows_supervisor",
  "github_autonomous_workflow",
  "safe_powershell7_execution",
  "isolated_git_worktrees",
  "visual_ui_regression",
  "camera_projector_hardware_qa",
  "automatic_error_repair",
  "signed_windows_updater",
  "mission_control_fleet_sync",
]);

export function isExactOwnerCapabilityManifest(value) {
  return (
    Array.isArray(value) &&
    value.length === OWNER_CAPABILITY_IDS.length &&
    value.every(
      (capability, index) => capability === OWNER_CAPABILITY_IDS[index],
    )
  );
}
