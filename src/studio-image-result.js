import { createHash } from "node:crypto";
import { STUDIO_IMAGE_MAX_BYTES } from "./studio-desktop-evidence.js";

function deny() {
  throw new Error("STUDIO_IMAGE_RESULT_INVALID");
}

// Convert only a verified, bounded PNG evidence envelope to native MCP image
// content. Never expose its base64 bytes in text/structured receipts or logs.
export function toStudioImageToolResult(envelope, expectedSha256, evidenceId) {
  if (
    !envelope ||
    typeof envelope !== "object" ||
    Array.isArray(envelope) ||
    envelope.mimeType !== "image/png" ||
    envelope.sha256 !== expectedSha256 ||
    envelope.evidenceId !== evidenceId ||
    typeof envelope.data !== "string" ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.data) ||
    envelope.data.length > Math.ceil((STUDIO_IMAGE_MAX_BYTES * 4) / 3) + 4 ||
    !Number.isInteger(envelope.bytes) ||
    envelope.bytes < 33 ||
    envelope.bytes > STUDIO_IMAGE_MAX_BYTES ||
    !Number.isInteger(envelope.width) ||
    envelope.width < 1 ||
    envelope.width > 3840 ||
    !Number.isInteger(envelope.height) ||
    envelope.height < 1 ||
    envelope.height > 2160
  )
    deny();

  const image = Buffer.from(envelope.data, "base64");
  if (
    image.length !== envelope.bytes ||
    image.toString("base64") !== envelope.data ||
    createHash("sha256").update(image).digest("hex") !== expectedSha256 ||
    image.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
    image.readUInt32BE(8) !== 13 ||
    image.toString("ascii", 12, 16) !== "IHDR" ||
    image.readUInt32BE(16) !== envelope.width ||
    image.readUInt32BE(20) !== envelope.height
  )
    deny();

  const receipt = {
    evidenceId,
    sha256: expectedSha256,
    bytes: image.length,
    width: envelope.width,
    height: envelope.height,
    source: "OWNER_PRIVATE_STUDIO_CAPTURE",
    liveVisualAcceptance: false,
  };
  return {
    content: [
      { type: "image", data: envelope.data, mimeType: "image/png" },
      { type: "text", text: JSON.stringify(receipt) },
    ],
    structuredContent: receipt,
  };
}
