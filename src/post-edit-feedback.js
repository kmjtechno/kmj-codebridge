// Fast deterministic post-edit syntax/diagnostic feedback and automatic
// lifecycle-hook session continuity snapshot builder.

import path from "node:path";
import vm from "node:vm";

export function checkPostEditFeedback(filePath, content) {
  const text = String(content ?? "");
  const ext = path.extname(filePath || "").toLowerCase();
  const diagnostics = [];

  if (ext === ".json") {
    try {
      JSON.parse(text);
    } catch (err) {
      diagnostics.push({
        severity: "error",
        code: "JSON_SYNTAX_ERROR",
        message: err.message,
      });
    }
    return { ok: diagnostics.length === 0, language: "json", diagnostics };
  }

  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    const stripped = text
      .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?/gm, "")
      .replace(/^\s*import\s+["'][^"']+["'];?/gm, "")
      .replace(/^\s*export\s+default\s+/gm, "const __default_export__ = ")
      .replace(
        /^\s*export\s+(?=(async\s+)?(function|class|const|let|var)\b)/gm,
        "",
      )
      .replace(/^\s*export\s*\{[^}]*\};?/gm, "");
    try {
      new vm.Script(stripped, { filename: filePath || "edit.js" });
    } catch (err) {
      diagnostics.push({
        severity: "error",
        code: "JS_SYNTAX_ERROR",
        message: err.message,
      });
    }
    if (/<<<<<<<|=======|>>>>>>>/.test(text)) {
      diagnostics.push({
        severity: "error",
        code: "MERGE_CONFLICT_MARKER",
        message: "Unresolved Git merge conflict marker detected.",
      });
    }
    return {
      ok: diagnostics.length === 0,
      language: "javascript",
      diagnostics,
    };
  }

  if (/<<<<<<<|=======|>>>>>>>/.test(text)) {
    diagnostics.push({
      severity: "error",
      code: "MERGE_CONFLICT_MARKER",
      message: "Unresolved Git merge conflict marker detected.",
    });
  }
  return {
    ok: diagnostics.length === 0,
    language: ext.replace(/^\./, "") || "text",
    diagnostics,
  };
}

export function buildAutoContinuitySnapshot(event = {}) {
  const safeSlice = (val, max) =>
    String(val || "")
      .replace(/[\r\n]+/g, " ")
      .trim()
      .slice(0, max);

  const objective = safeSlice(
    event.objective || "Continue active CodeBridge task",
    240,
  );
  const changed = Array.isArray(event.changedPaths)
    ? event.changedPaths.slice(0, 8).map((p) => safeSlice(p, 120))
    : [];
  const summary = safeSlice(
    event.summary ||
      `Auto-checkpoint after ${event.trigger || "edit"} (${changed.length} path(s): ${changed.join(", ")})`,
    1800,
  );
  const nextSteps =
    Array.isArray(event.nextSteps) && event.nextSteps.length > 0
      ? event.nextSteps.slice(0, 6).map((s) => safeSlice(s, 180))
      : ["Verify tests/CI and continue next mission DAG task."];

  return {
    lane: safeSlice(event.lane || "codebridge-24x7", 95),
    objective,
    summary,
    nextSteps,
    evidence: Array.isArray(event.evidence)
      ? event.evidence.slice(0, 10).map((e) => safeSlice(e, 180))
      : [],
    blockers: Array.isArray(event.blockers)
      ? event.blockers.slice(0, 8).map((b) => safeSlice(b, 160))
      : [],
  };
}
