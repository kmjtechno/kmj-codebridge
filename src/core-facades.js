// Unified core facades consolidating overlapping read, edit, and workspace
// tools while preserving 100% SHA-256 safety preconditions and legacy handlers.

export function resolveReadFacade(args = {}) {
  if (Array.isArray(args.files) && args.files.length > 0) {
    return {
      tool: "read_files_batch",
      args: {
        device: args.device,
        project: args.project,
        files: args.files,
      },
    };
  }
  if (args.tailLines) {
    return {
      tool: "read_file_tail",
      args: {
        device: args.device,
        project: args.project,
        path: args.path,
        maxLines: args.tailLines,
      },
    };
  }
  if (args.startLine || args.maxLines) {
    return {
      tool: "read_file_range",
      args: {
        device: args.device,
        project: args.project,
        path: args.path,
        startLine: args.startLine ?? 1,
        maxLines: args.maxLines ?? 200,
      },
    };
  }
  return {
    tool: "read_file",
    args: {
      device: args.device,
      project: args.project,
      path: args.path,
    },
  };
}

export function resolveEditFacade(args = {}) {
  if (Array.isArray(args.changes) && args.changes.length > 0) {
    return {
      tool: "write_files_atomic",
      args: {
        device: args.device,
        project: args.project,
        changes: args.changes,
        ...(args.leaseToken ? { leaseToken: args.leaseToken } : {}),
      },
    };
  }
  if (args.previewOnly === true) {
    return {
      tool: "preview_file",
      args: {
        device: args.device,
        project: args.project,
        path: args.path,
        content: args.content,
        expectedHash: args.expectedHash ?? null,
      },
    };
  }
  if (typeof args.oldText === "string" && typeof args.newText === "string") {
    return {
      tool: "edit_file",
      args: {
        device: args.device,
        project: args.project,
        path: args.path,
        oldText: args.oldText,
        newText: args.newText,
        expectedHash: args.expectedHash,
        ...(args.leaseToken ? { leaseToken: args.leaseToken } : {}),
      },
    };
  }
  return {
    tool: "write_file",
    args: {
      device: args.device,
      project: args.project,
      path: args.path,
      content: args.content,
      expectedHash: args.expectedHash ?? null,
      ...(args.leaseToken ? { leaseToken: args.leaseToken } : {}),
    },
  };
}

export function resolveWorkspaceFacade(args = {}) {
  if (!args.device && !args.project) {
    return {
      tool: "fleet_overview",
      args: { maxProjects: args.maxProjects ?? 8 },
    };
  }
  if (args.mode === "snapshot") {
    return {
      tool: "project_snapshot",
      args: {
        device: args.device,
        project: args.project,
        maxEntries: args.maxEntries ?? 50,
      },
    };
  }
  return {
    tool: "chat_workspace_open",
    args: {
      device: args.device,
      project: args.project,
      lane: args.lane ?? "main",
      ...(args.ifNoneMatch ? { ifNoneMatch: args.ifNoneMatch } : {}),
    },
  };
}
