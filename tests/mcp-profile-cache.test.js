import test from "node:test";
import assert from "node:assert/strict";
import {
  CORE_TOOL_TRIGGERS,
  applyActionTriggerDescription,
  createProfileListCache,
} from "../src/mcp-profile-cache.js";

test("all 16 core tool triggers lead with positive 'Use this when' guidance", () => {
  const entries = Object.entries(CORE_TOOL_TRIGGERS);
  assert.equal(entries.length, 16);
  for (const [name, desc] of entries) {
    assert.match(desc, /^Use this when /i, `${name} should start with trigger`);
    assert.ok(desc.length <= 240, `${name} trigger should stay concise`);
  }
  assert.equal(
    applyActionTriggerDescription("read_file", "fallback"),
    CORE_TOOL_TRIGGERS.read_file,
  );
  assert.equal(
    applyActionTriggerDescription("unknown_tool", "fallback"),
    "fallback",
  );
});

test("createProfileListCache caches profile responses with bounded LRU eviction", () => {
  const tools = [
    { name: "read_file", listEntry: { name: "read_file" } },
    { name: "github_pull_request", listEntry: { name: "github_pull_request" } },
    { name: "supervisor_status", listEntry: { name: "supervisor_status" } },
  ];
  const filterFn = (list, profiles) =>
    list.filter((item) =>
      profiles.some(
        (p) =>
          p === "full" ||
          (p === "core" && item.name === "read_file") ||
          (p === "github" && item.name.startsWith("github_")) ||
          (p === "ops" && item.name.startsWith("supervisor_")),
      ),
    );

  const cache = createProfileListCache(tools, filterFn, 3);
  const full1 = cache.get({ cacheKey: "full", profiles: ["full"] });
  assert.equal(full1.tools.length, 3);
  assert.equal(cache.stats().hits, 1);

  const core1 = cache.get({ cacheKey: "core", profiles: ["core"] });
  assert.deepEqual(
    core1.tools.map((t) => t.name),
    ["read_file"],
  );
  const core2 = cache.get({ cacheKey: "core", profiles: ["core"] });
  assert.equal(core2, core1);
  assert.equal(cache.stats().hits, 2);
  assert.equal(cache.stats().misses, 1);

  cache.get({ cacheKey: "github", profiles: ["github"] });
  cache.get({ cacheKey: "ops", profiles: ["ops"] });
  assert.ok(cache.stats().size <= 3);
  assert.equal(
    cache.get({ cacheKey: "full", profiles: ["full"] }).tools.length,
    3,
  );
});
