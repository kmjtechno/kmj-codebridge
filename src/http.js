import { fail } from "./errors.js";

function isIterable(stream) {
  return (
    stream != null &&
    (typeof stream[Symbol.asyncIterator] === "function" ||
      typeof stream[Symbol.iterator] === "function")
  );
}

export async function readJsonLimited(stream, maxBytes = 2 * 1024 * 1024) {
  if (!isIterable(stream)) fail("INVALID_JSON");
  let size = 0;
  const chunks = [];
  for await (const raw of stream) {
    const chunk = Buffer.from(raw);
    size += chunk.length;
    if (size > maxBytes) fail("BODY_TOO_LARGE");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    fail("INVALID_JSON");
  }
}

export async function readTextLimited(stream, maxBytes = 65536) {
  if (!isIterable(stream)) return "";
  let size = 0;
  const chunks = [];
  for await (const raw of stream) {
    const chunk = Buffer.from(raw);
    size += chunk.length;
    if (size > maxBytes) fail("BODY_TOO_LARGE");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
