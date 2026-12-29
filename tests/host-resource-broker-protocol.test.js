import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import { createHostBrokerServer } from "../src/host-resource-broker-server.js";

test("host endpoint rejects network and extra command fields without binding", async () => {
  const credential = randomBytes(32).toString("hex");
  const calls = [];
  const server = createHostBrokerServer({
    acquire(request) {
      calls.push(request);
      return { admitted: true };
    },
  });
  const request = {
    agent: "alpha",
    job: randomUUID(),
    project: "alpha",
    operation: "check",
  };
  function emit(body, remoteAddress, auth = credential) {
    return new Promise((resolve) => {
      const req = Object.assign(new EventEmitter(), {
        method: "POST",
        url: "/v1/acquire",
        headers: {
          authorization: "Bearer " + auth,
          "content-type": "application/json",
        },
        socket: { remoteAddress },
      });
      const res = {
        writeHead(status) {
          this.status = status;
        },
        end(payload) {
          resolve({ status: this.status, body: JSON.parse(payload) });
        },
      };
      server.emit("request", req, res);
      req.emit("data", Buffer.from(JSON.stringify(body)));
      req.emit("end");
    });
  }
  assert.equal((await emit(request, undefined)).body.admitted, true);
  assert.equal((await emit(request, "127.0.0.1")).status, 403);
  assert.equal((await emit({ ...request, shell: "x" }, undefined)).status, 400);
  assert.equal((await emit(request, undefined, "bad")).status, 401);
  assert.equal(calls.length, 1);
});
