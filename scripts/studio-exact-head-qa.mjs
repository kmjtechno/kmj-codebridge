import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const CORE_TESTS = ["desktop-smoke", "independent-engine", "media-control"];
const MEASURED_TESTS = ["measured-fisheye", "measured-surface"];
const RELEASE_TESTS = [
  "camera-login-store",
  "measured-surface-replay",
  "recovery-storage",
  "shared-surface-solver",
  "shipping-camera-vault",
];
const OFFLINE_TESTS = [...CORE_TESTS, ...MEASURED_TESTS, ...RELEASE_TESTS];

export function classifyStudioTestInventory(inventory) {
  const reject = () => {
    throw new Error("STUDIO_QA_TEST_INVENTORY_REJECTED");
  };
  if (!Array.isArray(inventory?.tests)) reject();
  const names = inventory.tests.map((test) => test?.name);
  if (
    names.some((name) => !OFFLINE_TESTS.includes(name)) ||
    new Set(names).size !== names.length ||
    CORE_TESTS.some((name) => !names.includes(name))
  )
    reject();
  // CTest can exit zero for disabled, skipped, or expected-failure tests.
  // Do not admit regex overrides that can ignore a failing exit status.
  for (const test of inventory.tests) {
    const properties = test.properties ?? [];
    if (!Array.isArray(properties)) reject();
    if (
      properties.some(
        (property) =>
          !property ||
          typeof property.name !== "string" ||
          (property.name === "DISABLED" && property.value !== false) ||
          (property.name === "WILL_FAIL" && property.value !== false) ||
          property.name === "PASS_REGULAR_EXPRESSION" ||
          property.name === "SKIP_RETURN_CODE" ||
          property.name === "SKIP_REGULAR_EXPRESSION",
      )
    )
      reject();
  }
  const measured = MEASURED_TESTS.filter((name) => names.includes(name));
  if (measured.length !== 0 && measured.length !== MEASURED_TESTS.length)
    reject();
  const release = RELEASE_TESTS.filter((name) => names.includes(name));
  if (
    release.length !== 0 &&
    (release.length !== RELEASE_TESTS.length ||
      measured.length !== MEASURED_TESTS.length)
  )
    reject();
  if (release.length === RELEASE_TESTS.length) return "FULL_RELEASE_INVENTORY";
  return measured.length === 0 ? "NOT_REGISTERED" : "REGISTERED";
}

// Only the complete named 10-test offline inventory can satisfy the profile
// advertised as "full". The 3 legacy tests remain useful for smoke checks,
// but must never produce an exact-head full QA success result.
export function requireStudioFullReleaseInventory(coverage) {
  if (coverage !== "FULL_RELEASE_INVENTORY")
    throw new Error("STUDIO_QA_FULL_RELEASE_INVENTORY_REQUIRED");
  return 10;
}

// First-party bounded job, invoked only through the exact-head Studio profile.
// The job runner owns the overall deadline and process-tree cancellation.
export function planStudioQa({ cmake, ctest, qt, build }) {
  return [
    {
      name: "configure",
      command: cmake,
      args: [
        "-S",
        ".",
        "-B",
        build,
        "-G",
        "Visual Studio 18 2026",
        "-A",
        "x64",
        "-DCMAKE_PREFIX_PATH=" + qt,
        "-DBUILD_TESTING=ON",
      ],
    },
    {
      name: "build",
      command: cmake,
      args: ["--build", build, "--config", "Release", "--parallel", "4"],
    },
    {
      name: "ctest",
      command: ctest,
      args: [
        "--test-dir",
        build,
        "-C",
        "Release",
        "--output-on-failure",
        "--no-tests=error",
        "-R",
        "^(" + OFFLINE_TESTS.join("|") + ")$",
      ],
    },
  ];
}

function ordinary(p, directory) {
  const s = fs.lstatSync(p);
  if (s.isSymbolicLink() || (directory ? !s.isDirectory() : !s.isFile()))
    throw new Error("STUDIO_QA_UNSAFE_PATH");
}

export function validateStudioLane({ cwd, state }) {
  const base = path.join(state, "isolated-worktrees", "kmj-calibration-studio");
  const realBase = fs.realpathSync(base);
  const realCwd = fs.realpathSync(cwd);
  ordinary(base, true);
  ordinary(cwd, true);
  if (
    realBase.toLowerCase() !== path.resolve(base).toLowerCase() ||
    realCwd.toLowerCase() !== path.resolve(cwd).toLowerCase() ||
    path.dirname(realCwd).toLowerCase() !== realBase.toLowerCase() ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(path.basename(realCwd))
  )
    throw new Error("STUDIO_QA_EXACT_LANE_REQUIRED");
  ordinary(path.join(realCwd, ".git"), false);
  ordinary(path.join(realCwd, "CMakeLists.txt"), false);
  const build = path.join(realCwd, ".kmj-codebridge-exact-build");
  // No reuse of an unknown output tree and no deletion of owner data.
  if (fs.existsSync(build)) throw new Error("STUDIO_QA_BUILD_EXISTS");
  return { cwd: realCwd, build };
}

function main() {
  if (process.platform !== "win32" || process.argv.length !== 6)
    throw new Error("STUDIO_QA_SCOPE");
  const [state, cmake, ctest, qt] = process.argv.slice(2);
  for (const value of [state, cmake, ctest, qt]) {
    if (!path.isAbsolute(value)) throw new Error("STUDIO_QA_SCOPE");
  }
  ordinary(cmake, false);
  ordinary(ctest, false);
  ordinary(path.join(qt, "bin", "Qt6Core.dll"), false);
  const { cwd, build } = validateStudioLane({ cwd: process.cwd(), state });
  const env = {
    ...process.env,
    PATH: path.join(qt, "bin") + path.delimiter + process.env.PATH,
  };
  for (const stage of planStudioQa({ cmake, ctest, qt, build })) {
    if (stage.name === "ctest") {
      const inventory = spawnSync(
        ctest,
        [...stage.args.slice(0, -2), "--show-only=json-v1"],
        {
          cwd,
          env,
          shell: false,
          windowsHide: true,
          encoding: "utf8",
          maxBuffer: 262144,
        },
      );
      if (inventory.error || inventory.status !== 0)
        throw new Error("STUDIO_QA_TEST_INVENTORY_FAILED");
      const coverage = classifyStudioTestInventory(
        JSON.parse(inventory.stdout),
      );
      console.log(
        "STUDIO_EXACT_QA_MEASURED=" +
          (coverage === "FULL_RELEASE_INVENTORY" ? "REGISTERED" : coverage),
      );
      console.log("STUDIO_EXACT_QA_INVENTORY=" + coverage);
      console.log("STUDIO_EXACT_QA_REQUIRED_TESTS=10");
      // Refuse 3/10 or 5/10 before executing CTest, even when -R and
      // --no-tests=error would otherwise let a subset return exit 0.
      requireStudioFullReleaseInventory(coverage);
    }
    const result = spawnSync(stage.command, stage.args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: "inherit",
    });
    if (result.error || result.signal || result.status !== 0) {
      console.error("STUDIO_EXACT_QA_STAGE_FAILED=" + stage.name);
      process.exitCode = 1;
      return;
    }
    console.log("STUDIO_EXACT_QA_STAGE_PASS=" + stage.name);
  }
  console.log("STUDIO_EXACT_QA=PASS");
  console.log("CALIBRATION_RELEASE_APPROVED=NO");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    main();
  } catch {
    console.error("STUDIO_EXACT_QA=BLOCKED");
    process.exitCode = 2;
  }
}
