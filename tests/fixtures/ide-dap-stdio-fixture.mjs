// Offline fixture only. No external debuggee, network, or arbitrary command.
import { DapFrameDecoder } from "../../src/ide-dap-transport.js";

const decoder = new DapFrameDecoder();
const mode = process.argv[2];
function send(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  process.stdout.write(
    Buffer.concat([
      Buffer.from("Content-Length: " + body.length + "\r\n\r\n"),
      body,
    ]),
  );
}

process.stderr.write("fixture-private-stderr\n");
process.stdin.on("data", (chunk) => {
  for (const request of decoder.push(chunk)) {
    if (mode === "silent") continue;
    const success = request.command === "threads";
    send({
      type: "response",
      request_seq: request.seq,
      command: request.command,
      success,
      ...(success
        ? { body: { threads: [{ id: 7, name: "fixture-private-name" }] } }
        : {}),
    });
  }
});
process.stdin.resume();

if (mode === "reverse") {
  send({ type: "request", command: "runInTerminal", seq: 1 });
} else {
  send({ type: "event", event: "stopped", body: { threadId: 7 } });
}
