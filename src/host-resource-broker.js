import fs from "node:fs";
import path from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { planHostAdmission } from "./host-resource-planner.js";

const id = /^[a-zA-Z0-9_-]{1,64}$/;
const jobId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const classes = new Set(["light", "standard", "heavy"]);
const deny = (reason) => ({ admitted: false, reason });
const hash = (value) => createHash("sha256").update(value).digest("hex");

function privateDirectory(directory) {
  if (!path.isAbsolute(directory) || fs.realpathSync(directory) !== directory)
    throw Error("HOST_BROKER_DIRECTORY_UNSAFE");
  const stat = fs.lstatSync(directory);
  if (
    !stat.isDirectory() ||
    (process.platform !== "win32" &&
      (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))
  )
    throw Error("HOST_BROKER_DIRECTORY_UNSAFE");
}

function privateDb(directory) {
  const file = path.join(directory, "host-leases.sqlite");
  try {
    const fd = fs.openSync(file, "wx", 0o600);
    fs.closeSync(fd);
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  const stat = fs.lstatSync(file);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    (process.platform !== "win32" &&
      (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))
  )
    throw Error("HOST_BROKER_DATABASE_UNSAFE");
  return file;
}

// This class belongs only in a dedicated trusted broker process. Never open
// its database from job workers or let untrusted callers inject probe callbacks.
// The operator must attest coverage, isolation and signed per-agent entitlement.
export class HostLeaseBroker {
  #db;
  #policies = new Map();
  #probe;
  #entitlement;
  #quiescence;
  #pilotCpuBudget;
  #maxRecords;
  #closed = false;

  constructor({
    directory,
    policies,
    probe,
    verifyEntitlement,
    verifyQuiescence,
    pilotCpuBudget = 4,
    maxRecords = 100000,
  }) {
    if (
      !Array.isArray(policies) ||
      policies.length < 1 ||
      policies.length > 64 ||
      typeof probe !== "function" ||
      typeof verifyEntitlement !== "function" ||
      typeof verifyQuiescence !== "function" ||
      !Number.isSafeInteger(pilotCpuBudget) ||
      pilotCpuBudget < 1 ||
      pilotCpuBudget > 16 ||
      !Number.isSafeInteger(maxRecords) ||
      maxRecords < 1 ||
      maxRecords > 1000000
    )
      throw Error("HOST_BROKER_POLICY_INVALID");
    const enrolledDigests = new Set();
    for (const item of policies) {
      if (
        !id.test(item?.agent ?? "") ||
        !digest.test(item?.credentialDigest ?? "") ||
        this.#policies.has(item.agent) ||
        enrolledDigests.has(item.credentialDigest) ||
        !Number.isSafeInteger(item.maxSlots) ||
        item.maxSlots < 1 ||
        item.maxSlots > 16 ||
        !Array.isArray(item.profiles) ||
        item.profiles.length < 1 ||
        item.profiles.length > 64
      )
        throw Error("HOST_BROKER_POLICY_INVALID");
      const profiles = new Map();
      for (const profile of item.profiles) {
        if (
          !id.test(profile?.project ?? "") ||
          !id.test(profile?.operation ?? "") ||
          !classes.has(profile?.jobClass)
        )
          throw Error("HOST_BROKER_PROFILE_INVALID");
        const key = profile.project + "/" + profile.operation;
        if (profiles.has(key)) throw Error("HOST_BROKER_PROFILE_INVALID");
        profiles.set(key, profile.jobClass);
      }
      enrolledDigests.add(item.credentialDigest);
      this.#policies.set(item.agent, {
        credentialDigest: item.credentialDigest,
        maxSlots: item.maxSlots,
        profiles,
      });
    }
    this.#probe = probe;
    this.#entitlement = verifyEntitlement;
    this.#quiescence = verifyQuiescence;
    this.#pilotCpuBudget = pilotCpuBudget;
    this.#maxRecords = maxRecords;
    privateDirectory(directory);
    this.#db = new DatabaseSync(privateDb(directory));
    try {
      this.#db.exec(`
        PRAGMA busy_timeout = 1500;
        PRAGMA journal_mode = DELETE;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS leases (
          agent TEXT NOT NULL, job TEXT NOT NULL, project TEXT NOT NULL,
          operation TEXT NOT NULL, cpu INTEGER NOT NULL CHECK(cpu > 0),
          memory INTEGER NOT NULL CHECK(memory > 0),
          released INTEGER NOT NULL DEFAULT 0 CHECK(released IN (0, 1)),
          PRIMARY KEY (agent, job)
        ) STRICT;
      `);
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  #authenticate(agent, credential) {
    if (
      typeof agent !== "string" ||
      typeof credential !== "string" ||
      credential.length < 32 ||
      credential.length > 256
    )
      return null;
    const policy = this.#policies.get(agent);
    if (!policy) return null;
    const actual = Buffer.from(hash(credential), "hex");
    const expected = Buffer.from(policy.credentialDigest, "hex");
    return timingSafeEqual(actual, expected) ? policy : null;
  }

  #transaction(action) {
    if (this.#closed) return deny("HOST_BROKER_CLOSED");
    let active = false;
    try {
      // Serialize independent clients/processes before sampling reservations.
      this.#db.exec("BEGIN IMMEDIATE");
      active = true;
      const result = action();
      this.#db.exec("COMMIT");
      active = false;
      return result;
    } catch {
      if (active) {
        try {
          this.#db.exec("ROLLBACK");
        } catch {
          // No positive receipt is returned when the outcome is uncertain.
        }
      }
      return deny("HOST_BROKER_UNAVAILABLE");
    }
  }

  acquire({ agent, credential, job, project, operation }) {
    const policy = this.#authenticate(agent, credential);
    if (!policy) return deny("HOST_BROKER_UNAUTHENTICATED");
    if (
      typeof job !== "string" ||
      !jobId.test(job) ||
      typeof project !== "string" ||
      typeof operation !== "string"
    )
      return deny("HOST_BROKER_REQUEST_INVALID");
    const jobClass = policy.profiles.get(project + "/" + operation);
    if (!jobClass) return deny("HOST_BROKER_PROFILE_DENIED");
    return this.#transaction(() => {
      const existing = this.#db
        .prepare("SELECT * FROM leases WHERE agent = ? AND job = ?")
        .get(agent, job);
      if (existing)
        return deny(
          existing.project !== project || existing.operation !== operation
            ? "HOST_BROKER_IDEMPOTENCY_CONFLICT"
            : existing.released
              ? "HOST_BROKER_JOB_ALREADY_RELEASED"
              : "HOST_BROKER_RESERVATION_EXISTS",
        );
      const records = this.#db
        .prepare("SELECT COUNT(*) AS count FROM leases")
        .get().count;
      if (records >= this.#maxRecords) return deny("HOST_BROKER_LEDGER_FULL");
      const aggregate = this.#db
        .prepare(
          "SELECT COALESCE(SUM(cpu), 0) AS cpu, COALESCE(SUM(memory), 0) AS memory FROM leases WHERE released = 0",
        )
        .get();
      const active = this.#db
        .prepare(
          "SELECT COUNT(*) AS count FROM leases WHERE agent = ? AND released = 0",
        )
        .get(agent).count;
      // Never accept pressure, memory, weights, or entitlement from a request.
      const ceiling = this.#entitlement(agent);
      if (!Number.isSafeInteger(ceiling) || ceiling < 1)
        return deny("HOST_BROKER_ENTITLEMENT_UNVERIFIED");
      const sample = this.#probe();
      const plan = planHostAdmission(
        {
          ...sample,
          reservedCpu: aggregate.cpu,
          reservedMemoryBytes: aggregate.memory,
          activeForAgent: active,
          licensedCapacity: Math.min(policy.maxSlots, ceiling),
          pilotCpuBudget: this.#pilotCpuBudget,
        },
        jobClass,
      );
      if (!plan.admissible) return deny(plan.reason);
      this.#db
        .prepare(
          "INSERT INTO leases (agent, job, project, operation, cpu, memory) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(
          agent,
          job,
          project,
          operation,
          plan.weight.cpu,
          plan.weight.memoryBytes,
        );
      return { admitted: true, job, weight: plan.weight };
    });
  }

  release({ agent, credential, job }) {
    if (!this.#authenticate(agent, credential))
      return deny("HOST_BROKER_UNAUTHENTICATED");
    if (typeof job !== "string" || !jobId.test(job))
      return deny("HOST_BROKER_REQUEST_INVALID");
    return this.#transaction(() => {
      const lease = this.#db
        .prepare("SELECT * FROM leases WHERE agent = ? AND job = ?")
        .get(agent, job);
      if (!lease) return deny("HOST_BROKER_LEASE_NOT_FOUND");
      if (lease.released) return { released: true, alreadyReleased: true };
      // A caller saying "finished", elapsed TTL, daemon restart, leader PID
      // exit, or a missing receipt are not proof that the workload is gone.
      // The broker's local trusted verifier must prove its isolated cgroup
      // is quiescent (or prove that the job never started).
      if (this.#quiescence(Object.freeze({ ...lease })) !== true)
        return deny("HOST_BROKER_QUIESCENCE_UNVERIFIED");
      this.#db
        .prepare("UPDATE leases SET released = 1 WHERE agent = ? AND job = ?")
        .run(agent, job);
      return { released: true, alreadyReleased: false };
    });
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#db.close();
  }
}
