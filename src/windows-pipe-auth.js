import { createHmac, timingSafeEqual } from "node:crypto";

export function windowsPipeRequestMac(token, nonce, clientNonce, request) {
  return createHmac("sha256", token)
    .update(
      JSON.stringify(["kmj-pipe-request-v2", nonce, clientNonce, request]),
    )
    .digest("hex");
}

export function windowsPipeResponseMac(
  token,
  nonce,
  clientNonce,
  requestMac,
  payload,
) {
  return createHmac("sha256", token)
    .update(
      JSON.stringify([
        "kmj-pipe-response-v2",
        nonce,
        clientNonce,
        requestMac,
        payload,
      ]),
    )
    .digest("hex");
}

export function windowsPipeMacMatches(expected, actual) {
  return (
    typeof actual === "string" &&
    /^[a-f0-9]{64}$/.test(actual) &&
    timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(actual, "hex"))
  );
}
