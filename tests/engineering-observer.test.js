import assert from "node:assert/strict";
import test from "node:test";
import { evaluateEngineeringObservations } from "../src/engineering-observer.js";

const project = "kmj-codebridge";
const make = (overrides = {}) => ({
  eventId: "evt-00000001",
  project,
  sessionId: "chat-00000001",
  skill: "debugging",
  kind: "ci_failure",
  causeCode: "GITHUB_ACTIONS_PRESTART",
  evidence: "REPRODUCED",
  ...overrides,
});

test("empty review is deterministic, read-only and zero-cost", () => {
  const actual = evaluateEngineeringObservations({ project });
  assert.deepEqual(actual.proposals, []);
  assert.equal(actual.durableStateSaved, false);
  assert.equal(actual.liveSkillsChanged, false);
  assert.equal(actual.automaticExecution, false);
  assert.equal(actual.paidModelCalls, false);
  assert.equal(actual.externalEvidenceVerified, false);
});

test("single session never auto-promotes error to a new skill gate", () => {
  const result = evaluateEngineeringObservations({
    project,
    observations: [make()],
  });
  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0].stage, "EVIDENCE_COLLECTION");
  assert.equal(result.proposals[0].status, "PROPOSED_NOT_INSTALLED");
});

test("two independent observed sessions suggest structural guard review only", () => {
  const observations = [
    make(),
    make({
      eventId: "evt-00000002",
      sessionId: "chat-00000002",
      kind: "user_correction",
      evidence: "USER_CONFIRMED",
    }),
  ];
  const result = evaluateEngineeringObservations({ project, observations });
  assert.equal(result.proposals[0].stage, "STRUCTURAL_GUARD_REVIEW");
  assert.equal(result.proposals[0].distinctSessions, 2);
  assert.equal(result.proposals[0].sessionsWithAssertedEvidence, 2);
  assert.equal(result.proposals[0].externalEvidenceVerified, false);
  assert.ok(
    result.proposals[0].requiredGates.includes("exact-head required CI"),
  );
  const reversed = evaluateEngineeringObservations({
    project,
    observations: [...observations].reverse(),
  });
  assert.deepEqual(result, reversed);
});

test("same-session duplicates never masquerade as independent reproduction", () => {
  const actual = evaluateEngineeringObservations({
    project,
    observations: [
      make(),
      make({ eventId: "evt-00000002", kind: "skill_gap" }),
      make(),
    ],
  });
  assert.equal(actual.ingested, 2);
  assert.equal(actual.idempotentReplays, 1);
  assert.equal(actual.proposals[0].distinctSessions, 1);
  assert.equal(actual.proposals[0].stage, "EVIDENCE_COLLECTION");
});

test("idempotency-key reuse with changed evidence fails closed", () => {
  assert.throws(
    () =>
      evaluateEngineeringObservations({
        project,
        observations: [make(), make({ evidence: "UNVERIFIED" })],
      }),
    /ENGINEERING_OBSERVER_CONFLICTING_REPLAY/,
  );
});

test("unverified signals do not become trustworthy from repetition", () => {
  const actual = evaluateEngineeringObservations({
    project,
    observations: [
      make({ evidence: "UNVERIFIED" }),
      make({
        eventId: "evt-00000002",
        sessionId: "chat-00000002",
        evidence: "UNVERIFIED",
      }),
    ],
  });
  assert.equal(actual.proposals[0].distinctSessions, 2);
  assert.equal(actual.proposals[0].sessionsWithAssertedEvidence, 0);
  assert.equal(actual.proposals[0].stage, "EVIDENCE_COLLECTION");
});

test("tenant/project and arbitrary secret-bearing fields are rejected atomically", () => {
  const invalid = [
    make({ project: "kmj-cinecore" }),
    make({ rawLog: "client data" }),
    make({ causeCode: "password=secret" }),
    make({ evidence: "SUCCESS" }),
    make({ eventId: "x" }),
    make({ skill: "not-installed-skill" }),
  ];
  for (const item of invalid)
    assert.throws(
      () =>
        evaluateEngineeringObservations({
          project,
          observations: [make(), item],
        }),
      /ENGINEERING_OBSERVER_(INVALID_EVENT_OR_SCOPE|CONFLICTING_REPLAY)/,
    );
});

test("event budget and project identity are strictly bounded", () => {
  assert.throws(
    () =>
      evaluateEngineeringObservations({
        project,
        observations: Array.from({ length: 33 }, () => make()),
      }),
    /ENGINEERING_OBSERVER_INVALID_REQUEST/,
  );
  assert.throws(
    () =>
      evaluateEngineeringObservations({
        project: "../other",
        observations: [],
      }),
    /ENGINEERING_OBSERVER_INVALID_REQUEST/,
  );
});

test("different causes are never incorrectly merged as one systemic failure", () => {
  const r = evaluateEngineeringObservations({
    project,
    observations: [
      make(),
      make({
        eventId: "evt-00000002",
        sessionId: "chat-00000002",
        causeCode: "POSTGRES_FTS_MISMATCH",
      }),
    ],
  });
  assert.equal(r.proposalCount, 2);
  assert.ok(
    r.proposals.every((proposal) => proposal.stage === "EVIDENCE_COLLECTION"),
  );
});

test("only independently asserted skill gaps reach new-skill design review", () => {
  const signals = [
    make(),
    make({
      eventId: "evt-00000002",
      sessionId: "chat-00000002",
    }),
    make({
      eventId: "evt-00000003",
      sessionId: "chat-00000003",
      kind: "skill_gap",
      evidence: "UNVERIFIED",
    }),
  ];
  const partial = evaluateEngineeringObservations({
    project,
    observations: signals,
  });
  assert.equal(partial.proposals[0].stage, "STRUCTURAL_GUARD_REVIEW");
  assert.equal(partial.newSkillCandidates[0].stage, "EVIDENCE_COLLECTION");
  assert.equal(partial.newSkillCandidates[0].sessionsWithAssertedEvidence, 0);

  const gaps = [
    make({ kind: "skill_gap" }),
    make({
      eventId: "evt-00000002",
      sessionId: "chat-00000002",
      kind: "skill_gap",
      evidence: "USER_CONFIRMED",
    }),
  ];
  const result = evaluateEngineeringObservations({
    project,
    observations: gaps,
  });
  const candidate = result.newSkillCandidates[0];
  assert.equal(candidate.stage, "NEW_SKILL_DESIGN_REVIEW");
  assert.equal(candidate.externalEvidenceVerified, false);
  assert.equal(candidate.status, "PROPOSED_NOT_INSTALLED");
  assert.equal(result.liveSkillsChanged, false);
  assert.deepEqual(
    result,
    evaluateEngineeringObservations({
      project,
      observations: [...gaps].reverse(),
    }),
  );
});

test("cross-cutting candidates require two skills and independent asserted sessions", () => {
  const first = make();
  const sameSession = make({
    eventId: "evt-00000002",
    skill: "security-hardening",
  });
  const distinct = { ...sameSession, sessionId: "chat-00000002" };
  for (const other of [sameSession, { ...distinct, evidence: "UNVERIFIED" }]) {
    const result = evaluateEngineeringObservations({
      project,
      observations: [first, other],
    });
    assert.equal(result.crossCuttingCandidates[0].stage, "EVIDENCE_COLLECTION");
  }
  const result = evaluateEngineeringObservations({
    project,
    observations: [first, distinct],
  });
  const candidate = result.crossCuttingCandidates[0];
  assert.equal(candidate.stage, "CROSS_SKILL_REVIEW");
  assert.deepEqual(candidate.affectedSkills, [
    "debugging",
    "security-hardening",
  ]);
  assert.equal(candidate.externalEvidenceVerified, false);
  assert.equal(result.durableStateSaved, false);
  assert.equal(result.automaticExecution, false);
  const replay = evaluateEngineeringObservations({
    project,
    observations: [distinct, first, distinct],
  });
  assert.equal(replay.idempotentReplays, 1);
  assert.deepEqual(
    replay.crossCuttingCandidates,
    result.crossCuttingCandidates,
  );
});
