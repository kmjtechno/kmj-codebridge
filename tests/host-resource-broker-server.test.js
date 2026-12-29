import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { createHostBrokerServer } from "../src/host-resource-broker-server.js";

test("local broker protocol accepts only bounded scoped fields", async (t) => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "kmj-broker-socket-"),
  );
  const socketPath =
    process.platform === "win32"
      ? "\\\\.\\pipe\\kmj-broker-" + randomUUID()
      : path.join(directory, "broker.sock");
  const credential = randomBytes(32).toString("hex");
  const requests = [];
  const server = createHostBrokerServer({
    acquire(request) {
      requests.push(request);
      return { admitted: true, job: request.job };
    },
    release() {
      return { released: true };
    },
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });
  const send = (body, token = credential, route = "/v1/acquire") =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          socketPath,
          path: route,
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
        },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () => {
            resolve({
              status: res.statusCode,
              body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
            });
          });
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify(body));
    });
  const request = {
    agent: "alpha",
    job: randomUUID(),
    project: "alpha",
    operation: "check",
  };
  assert.equal((await send(request)).body.admitted, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].credential, credential);
  assert.equal((await send({ ...request, cpu: "0" })).status, 400);
  assert.equal((await send(request, "invalid")).status, 401);
  assert.equal((await send(request, credential, "/shell")).status, 404);
  assert.equal(requests.length, 1);
});
