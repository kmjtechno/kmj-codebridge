const freeze = (value) => Object.freeze(value);

const PRESETS = freeze({
  "node-standard": freeze({
    node_deps: freeze({
      category: "network",
      description: "Install locked Node dependencies with npm ci.",
      command: "npm",
      variants: freeze({
        locked: freeze({ args: ["ci"], timeoutMs: 300000 }),
      }),
    }),
    node_verify: freeze({
      category: "build",
      description: "Run common bounded Node verification scripts.",
      command: "npm",
      variants: freeze({
        test: freeze({ args: ["test"], timeoutMs: 300000 }),
        build: freeze({ args: ["run", "build"], timeoutMs: 300000 }),
        check: freeze({ args: ["run", "check"], timeoutMs: 300000 }),
        lint: freeze({ args: ["run", "lint"], timeoutMs: 300000 }),
        typecheck: freeze({ args: ["run", "typecheck"], timeoutMs: 300000 }),
      }),
    }),
    node_format: freeze({
      category: "write",
      description: "Run the repository-defined Node formatter.",
      command: "npm",
      variants: freeze({
        write: freeze({ args: ["run", "format"], timeoutMs: 300000 }),
      }),
    }),
    node_dev: freeze({
      category: "build",
      description:
        "Run the repository-defined Node development process as a cancellable bounded job.",
      command: "npm",
      variants: freeze({
        start: freeze({ args: ["run", "dev"], timeoutMs: 300000 }),
      }),
    }),
  }),
  // Explicit owner enrollment for the dedicated, non-root ELITE dev agent.
  // The dispatcher also checks the fixed device/project and the exact lane SHA.
  "codebridge-isolated-dev": freeze({
    codebridge_dev_deps: freeze({
      category: "network",
      description:
        "Install locked CodeBridge dependencies in a pinned development lane without lifecycle scripts.",
      requireIsolatedLane: true,
      command: "npm",
      variants: freeze({
        locked: freeze({
          args: [
            "ci",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--prefer-offline",
          ],
          timeoutMs: 300000,
        }),
      }),
    }),
    codebridge_dev_verify: freeze({
      category: "build",
      description:
        "Run fixed CodeBridge checks or tests in an exact-SHA isolated development lane.",
      requireIsolatedLane: true,
      command: "npm",
      variants: freeze({
        check: freeze({ args: ["run", "check"], timeoutMs: 300000 }),
        test: freeze({ args: ["test"], timeoutMs: 300000 }),
        fast_check: freeze({
          args: ["run", "check:fast-local"],
          timeoutMs: 300000,
        }),
        fast_test: freeze({
          args: ["run", "test:fast-local"],
          timeoutMs: 300000,
        }),
      }),
    }),
  }),
  // Opt-in and non-deploying. On a production host these project-defined
  // scripts must run only in an isolated SHA-pinned worktree/lane, never in
  // the live Laravel deployment checkout. A successful run is local evidence,
  // NOT a replacement for required GitHub branch-protection checks.
  "main-platform-ui-ci": freeze({
    main_platform_ui_ci: freeze({
      category: "build",
      description:
        "Run fixed Main Platform frontend checks on an approved isolated project worktree; never issue licenses, migrate databases or deploy.",
      command: "npm",
      variants: freeze({
        check: freeze({
          args: ["--prefix", "apps/platform", "run", "check"],
          timeoutMs: 300000,
        }),
        types: freeze({
          args: ["--prefix", "apps/platform", "run", "types:check"],
          timeoutMs: 300000,
        }),
        build: freeze({
          args: ["--prefix", "apps/platform", "run", "build"],
          timeoutMs: 300000,
        }),
      }),
    }),
  }),
  "python-standard": freeze({
    python_deps: freeze({
      category: "network",
      description: "Install Python dependencies from requirements.txt.",
      command: "python3",
      variants: freeze({
        requirements: freeze({
          args: ["-m", "pip", "install", "-r", "requirements.txt"],
          timeoutMs: 300000,
        }),
      }),
    }),
    python_verify: freeze({
      category: "build",
      description: "Run bounded Python verification.",
      command: "python3",
      variants: freeze({
        test: freeze({ args: ["-m", "pytest"], timeoutMs: 300000 }),
        compile: freeze({
          args: ["-m", "compileall", "-q", "."],
          timeoutMs: 300000,
        }),
      }),
    }),
  }),
  "cargo-standard": freeze({
    cargo_verify: freeze({
      category: "build",
      description: "Run common bounded Cargo verification.",
      command: "cargo",
      variants: freeze({
        check: freeze({ args: ["check", "--locked"], timeoutMs: 300000 }),
        build: freeze({ args: ["build", "--locked"], timeoutMs: 300000 }),
        test: freeze({ args: ["test", "--locked"], timeoutMs: 300000 }),
        clippy: freeze({
          args: ["clippy", "--locked", "--", "-D", "warnings"],
          timeoutMs: 300000,
        }),
        format_check: freeze({
          args: ["fmt", "--", "--check"],
          timeoutMs: 300000,
        }),
      }),
    }),
    cargo_format: freeze({
      category: "write",
      description: "Format the authorized Rust project.",
      command: "cargo",
      variants: freeze({
        write: freeze({ args: ["fmt"], timeoutMs: 300000 }),
      }),
    }),
  }),
  // Explicit opt-in only. Commands run on the authorized project device and
  // can execute CMakeLists.txt / CTest definitions from that project. They
  // never install, publish, sign, or change an external deployment.
  "cmake-standard": freeze({
    cmake_configure: freeze({
      category: "build",
      description:
        "Configure approved CMake project in a fixed local build directory.",
      command: "cmake",
      variants: freeze({
        default: freeze({
          args: ["-S", ".", "-B", ".kmj-codebridge-build"],
          timeoutMs: 300000,
        }),
      }),
    }),
    cmake_build: freeze({
      category: "build",
      description: "Build configured CMake project with bounded parallelism.",
      command: "cmake",
      variants: freeze({
        debug: freeze({
          args: [
            "--build",
            ".kmj-codebridge-build",
            "--config",
            "Debug",
            "--parallel",
            "2",
          ],
          timeoutMs: 300000,
        }),
        release: freeze({
          args: [
            "--build",
            ".kmj-codebridge-build",
            "--config",
            "Release",
            "--parallel",
            "2",
          ],
          timeoutMs: 300000,
        }),
      }),
    }),
    cmake_test: freeze({
      category: "build",
      description: "Run bounded CTest suite from the fixed build directory.",
      command: "ctest",
      variants: freeze({
        debug: freeze({
          args: [
            "--test-dir",
            ".kmj-codebridge-build",
            "--output-on-failure",
            "-C",
            "Debug",
            "--parallel",
            "2",
          ],
          timeoutMs: 300000,
        }),
        release: freeze({
          args: [
            "--test-dir",
            ".kmj-codebridge-build",
            "--output-on-failure",
            "-C",
            "Release",
            "--parallel",
            "2",
          ],
          timeoutMs: 300000,
        }),
      }),
    }),
  }),
  // Explicit per-project opt-in: the executable is Node itself and the
  // project-scoped script path is fixed. No arbitrary launch path, shell,
  // desktop privilege, screenshot upload, or input injection is provided.
  // The administrator must install/review the project-side QA script first.
  "windows-visual-qa": freeze({
    windows_visual_qa: freeze({
      category: "build",
      description:
        "Run administrator-approved native Windows UI visual QA scripts in the authorized project; evidence stays on device.",
      command: "node",
      variants: freeze({
        capture: freeze({
          args: ["scripts/codebridge-ui-qa.mjs", "capture"],
          timeoutMs: 120000,
        }),
        compare: freeze({
          args: ["scripts/codebridge-ui-qa.mjs", "compare"],
          timeoutMs: 120000,
        }),
        accessibility: freeze({
          args: ["scripts/codebridge-ui-qa.mjs", "accessibility"],
          timeoutMs: 120000,
        }),
      }),
    }),
  }),
  // Windows Python application QA is opt-in per authorized project. Only
  // administrator-reviewed fixed project-local Node entrypoints are invoked.
  // No shell, external path arguments, installer, interactive desktop takeover,
  // or arbitrary process execution is exposed to an AI client.
  "windows-python-trial-qa": freeze({
    windows_python_trial_qa: freeze({
      category: "build",
      description:
        "Run approved Windows Python project interpreter doctor, local tests, or non-interactive GUI smoke checks.",
      command: "node",
      variants: freeze({
        doctor: freeze({
          args: ["scripts/codebridge-python-trial-qa.mjs", "doctor"],
          timeoutMs: 30000,
        }),
        tests: freeze({
          args: ["scripts/codebridge-python-trial-qa.mjs", "tests"],
          timeoutMs: 300000,
        }),
        smoke: freeze({
          args: ["scripts/codebridge-python-trial-qa.mjs", "smoke"],
          timeoutMs: 120000,
        }),
      }),
    }),
  }),
  // Explicit opt-in for the KMJ Calibration Pro V4 C++ project only.
  // The existing project-owned deterministic verifier configures, builds, and
  // tests Debug AND Release. It cannot scan hardware, promote a calibration
  // package, bypass optical gates, sign or publish a release.
  "calibration-v4-software-qa": freeze({
    calibration_v4_qa: freeze({
      category: "build",
      description:
        "Run KMJ Calibration Pro V4 deterministic Debug/Release CMake and CTest software verification in a SHA-pinned detached worktree; never scan or release hardware.",
      command: process.platform === "win32" ? "python" : "python3",
      variants: freeze({
        full: freeze({
          args: ["tools/verify.py"],
          timeoutMs: 300000,
        }),
      }),
    }),
  }),
  // Explicit owner opt-in: run the project-owned Qt Release/CTest verifier
  // only in a detached exact-head CodeBridge worktree; never scan hardware,
  // activate projectors, promote a package, or overwrite KJStandalone-Qt612.
  "calibration-studio-qt-offline": freeze({
    calibration_studio_qt_qa: freeze({
      category: "build",
      description:
        "Verify KMJ Calibration Studio Qt 6.12 Release, offline CTests and native screenshots at detached exact HEAD.",
      command: process.platform === "win32" ? "python" : "python3",
      variants: freeze({
        full: freeze({
          args: ["tools/codebridge_locked_release_qa.py"],
          timeoutMs: 300000,
        }),
      }),
    }),
  }),
  "go-standard": freeze({
    go_verify: freeze({
      category: "build",
      description: "Run common bounded Go verification.",
      command: "go",
      variants: freeze({
        test: freeze({ args: ["test", "./..."], timeoutMs: 300000 }),
        vet: freeze({ args: ["vet", "./..."], timeoutMs: 300000 }),
        build: freeze({ args: ["build", "./..."], timeoutMs: 300000 }),
      }),
    }),
    go_format: freeze({
      category: "write",
      description: "Format the authorized Go project.",
      command: "gofmt",
      variants: freeze({
        write: freeze({ args: ["-w", "."], timeoutMs: 300000 }),
      }),
    }),
  }),
  "dotnet-standard": freeze({
    dotnet_restore: freeze({
      category: "network",
      description: "Restore locked .NET dependencies in an isolated IDE lane.",
      requireIsolatedLane: true,
      command: "dotnet",
      variants: freeze({
        locked: freeze({
          args: ["restore", "--locked-mode"],
          timeoutMs: 300000,
        }),
      }),
    }),
    dotnet_verify: freeze({
      category: "build",
      description:
        "Build or test a restored .NET project in an isolated IDE lane.",
      requireIsolatedLane: true,
      command: "dotnet",
      variants: freeze({
        build: freeze({ args: ["build", "--no-restore"], timeoutMs: 300000 }),
        test: freeze({ args: ["test", "--no-restore"], timeoutMs: 300000 }),
      }),
    }),
  }),
  "java-maven-standard": freeze({
    maven_verify: freeze({
      category: "build",
      description:
        "Run offline Maven compile and tests in an isolated IDE lane.",
      requireIsolatedLane: true,
      command: "mvn",
      variants: freeze({
        compile: freeze({
          args: ["--batch-mode", "--offline", "compile"],
          timeoutMs: 300000,
        }),
        test: freeze({
          args: ["--batch-mode", "--offline", "test"],
          timeoutMs: 300000,
        }),
        verify: freeze({
          args: ["--batch-mode", "--offline", "verify"],
          timeoutMs: 300000,
        }),
      }),
    }),
  }),
});

// Fail closed on the production/main checkout even after an administrator
// explicitly enables the Main Platform frontend CI profile.
export function commandRequiresIsolatedLane(commandId) {
  return [
    "codebridge_dev_deps",
    "codebridge_dev_verify",
    "main_platform_ui_ci",
    "calibration_v4_qa",
    "calibration_studio_qt_qa",
    "calibration_studio_package",
  ].includes(commandId);
}

// Machine-readable version of the command-profile contract documented in
// docs/COMMAND-PROFILE-SCHEMA.md. Informational only: it does not change which
// commands may run. Bump it together with the document when a field is added.
export const COMMAND_PROFILE_SCHEMA_VERSION = "1.5";

export const COMMAND_PRESET_IDS = Object.freeze(Object.keys(PRESETS));

const clone = (value) => structuredClone(value);

export function expandCommandPresets(presetIds = [], explicitCommands = {}) {
  const commands = {};
  for (const presetId of presetIds) {
    const preset = PRESETS[presetId];
    if (!preset) throw new Error("UNKNOWN_COMMAND_PRESET");
    Object.assign(commands, clone(preset));
  }
  return { ...commands, ...explicitCommands };
}
