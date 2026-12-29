import http from "node:http";

const tokenPattern = /^Bearer ([A-Za-z0-9_-]{32,256})$/;
const fields = {
  "/v1/acquire": ["agent", "job", "project", "operation"],
  "/v1/release": ["agent", "job"],
};
const maxBytes = 4096;

// Return a local protocol server, not a listener exposed to a network. The
// installed service must use an owner-enrolled Unix socket/ACL; never expose
// this endpoint over HTTP on any IP address. Callers cannot select shell,
// filesystem paths, weights, resource samples, or process exit evidence.
export function createHostBrokerServer(broker) {
  const server = http.createServer((req, res) => {
    const send = (status, payload) => {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        Connection: "close",
      });
      res.end(JSON.stringify(payload));
    };
    const fail = (status, reason) => send(status, { admitted: false, reason });
    if (req.method !== "POST" || !Object.hasOwn(fields, req.url))
      return fail(404, "HOST_BROKER_ROUTE_DENIED");
    const credential = tokenPattern.exec(req.headers.authorization ?? "")?.[1];
    if (!credential) return fail(401, "HOST_BROKER_UNAUTHENTICATED");
    if (req.headers["content-type"] !== "application/json")
      return fail(415, "HOST_BROKER_REQUEST_INVALID");
    // The handler is deliberately local-only even if someone mistakenly
    // listens on a TCP port. Unix socket addresses are undefined in Node.
    if (req.socket.remoteAddress !== undefined)
      return fail(403, "HOST_BROKER_LOCAL_SOCKET_REQUIRED");

    const chunks = [];
    let size = 0;
    let rejected = false;
    req.on("data", (chunk) => {
      if (rejected) return;
      size += chunk.length;
      if (size > maxBytes) {
        rejected = true;
        fail(413, "HOST_BROKER_REQUEST_TOO_LARGE");
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", () => fail(400, "HOST_BROKER_REQUEST_INVALID"));
    req.on("end", () => {
      if (rejected) return;
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return fail(400, "HOST_BROKER_REQUEST_INVALID");
      }
      const expected = fields[req.url];
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(body).length !== expected.length ||
        !expected.every(
          (key) => Object.hasOwn(body, key) && typeof body[key] === "string",
        )
      )
        return fail(400, "HOST_BROKER_REQUEST_INVALID");
      try {
        const result =
          req.url === "/v1/acquire"
            ? broker.acquire({ ...body, credential })
            : broker.release({ ...body, credential });
        return send(
          result.reason === "HOST_BROKER_UNAUTHENTICATED" ? 401 : 200,
          result,
        );
      } catch {
        return fail(503, "HOST_BROKER_UNAVAILABLE");
      }
    });
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 3000;
  server.maxHeadersCount = 16;
  server.maxRequestsPerSocket = 1;
  server.setTimeout(5000, (socket) => socket.destroy());
  return server;
}
