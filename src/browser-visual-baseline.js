// Compare only verified, private, fixed-route Chromium screenshot receipts.
// All reads stay within a CodeBridge-derived job directory; never return pixels.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";

const ROUTES = ["/", "/products", "/login"];
const VIEWPORTS = ["desktop", "tablet", "mobile"];
const SHA = /^[a-f0-9]{64}$/;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PIXELS = 8 * 1024 * 1024;
const SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const STYLE_KEYS = [
  "rootColor",
  "rootBackground",
  "rootFontSize",
  "bodyColor",
  "bodyBackground",
  "bodyFontSize",
];

function fail() {
  throw Error("BROWSER_VISUAL_BASELINE_INVALID");
}

function checksum(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function checkedDate(value) {
  if (
    typeof value !== "string" ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    fail();
  return Date.parse(value);
}

function receiptFiles(data, directory) {
  let root;
  try {
    root = fs.lstatSync(directory);
  } catch {
    fail();
  }
  if (!root.isDirectory() || root.isSymbolicLink()) fail();
  if (
    data?.schema !== "kmj-browser-v1" ||
    data.target !== "kmj_public" ||
    data.origin !== "https://kmjtechno.com" ||
    data.mode !== "anonymous_read_only" ||
    data.verdict !== "PASS" ||
    !Array.isArray(data.samples) ||
    data.samples.length !== 9
  )
    fail();
  const timestamp = checkedDate(data.checkedAt);
  const samples = new Map();
  for (const item of data.samples) {
    if (
      !VIEWPORTS.includes(item?.viewport) ||
      !ROUTES.includes(item?.path) ||
      !Array.isArray(item.failures) ||
      item.failures.length ||
      item.httpStatus !== 200 ||
      !Number.isInteger(item.overflowPx) ||
      item.overflowPx < 0 ||
      item.overflowPx > 2 ||
      item.brokenImages !== 0 ||
      item.pendingImages !== 0 ||
      item.failedImages !== 0 ||
      item.exceptions !== 0 ||
      !Number.isInteger(item.bytes) ||
      item.bytes < 64 ||
      item.bytes > MAX_IMAGE_BYTES ||
      !SHA.test(item.sha256)
    )
      fail();
    const name =
      item.viewport +
      "-" +
      (item.path === "/" ? "home" : item.path.slice(1)) +
      ".png";
    if (item.screenshot !== name || samples.has(name)) fail();
    const filePath = path.join(directory, name);
    let screenshot;
    try {
      const stat = fs.lstatSync(filePath);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.nlink !== 1 ||
        stat.size !== item.bytes
      )
        fail();
      screenshot = fs.readFileSync(filePath);
    } catch {
      fail();
    }
    if (checksum(screenshot) !== item.sha256) fail();
    const observedStyles = item.observedStyleHashes;
    if (
      observedStyles !== undefined &&
      (observedStyles === null ||
        typeof observedStyles !== "object" ||
        Array.isArray(observedStyles) ||
        Object.keys(observedStyles).sort().join(",") !==
          [...STYLE_KEYS].sort().join(",") ||
        STYLE_KEYS.some((key) => !SHA.test(observedStyles[key])))
    )
      fail();
    if (
      observedStyles === undefined &&
      item.styleObservationsUnavailable !== undefined &&
      item.styleObservationsUnavailable !== true
    )
      fail();
    samples.set(name, {
      viewport: item.viewport,
      route: item.path,
      bytes: screenshot,
      sha: item.sha256,
      observedStyles,
    });
  }
  if (samples.size !== 9) fail();
  return { timestamp, samples };
}

// Minimal fixed-scope PNG decoder. Unsupported color/bit-depth/interlace
// is reported as incomparable, never interpreted as identical pixels.
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let i = 0; i < 8; i++)
    value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const value of bytes) crc = CRC_TABLE[(crc ^ value) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function decodePng(bytes) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(SIGNATURE)) fail();
  let offset = 8;
  let header = null;
  let ended = false;
  const parts = [];
  let compressedBytes = 0;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (length > MAX_IMAGE_BYTES || end > bytes.length) fail();
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const chunk = bytes.subarray(offset + 8, offset + 8 + length);
    if (
      crc32(bytes.subarray(offset + 4, offset + 8 + length)) !==
      bytes.readUInt32BE(offset + 8 + length)
    )
      fail();
    if (type === "IHDR") {
      if (header || offset !== 8 || length !== 13) fail();
      header = {
        width: chunk.readUInt32BE(0),
        height: chunk.readUInt32BE(4),
        depth: chunk[8],
        color: chunk[9],
        compression: chunk[10],
        filter: chunk[11],
        interlace: chunk[12],
      };
      if (
        header.width < 1 ||
        header.height < 1 ||
        header.width * header.height > MAX_PIXELS ||
        header.compression !== 0 ||
        header.filter !== 0
      )
        fail();
    } else if (type === "IDAT") {
      if (!header || ended) fail();
      compressedBytes += chunk.length;
      if (compressedBytes > MAX_IMAGE_BYTES) fail();
      parts.push(chunk);
    } else if (type === "IEND") {
      if (!header || length !== 0 || parts.length === 0) fail();
      ended = true;
      offset = end;
      break;
    } else if (!header || (type.charCodeAt(0) & 32) === 0) {
      // Unknown critical chunks cannot be safely decoded.
      fail();
    }
    offset = end;
  }
  if (!ended || offset !== bytes.length) fail();
  if (
    header.depth !== 8 ||
    ![2, 6].includes(header.color) ||
    header.interlace !== 0
  )
    return { kind: "UNSUPPORTED", width: header.width, height: header.height };
  const stride = header.color === 6 ? 4 : 3;
  const rowBytes = header.width * stride;
  const expected = header.height * (rowBytes + 1);
  let compressed;
  try {
    compressed = inflateSync(Buffer.concat(parts), {
      maxOutputLength: expected + 1,
    });
  } catch {
    fail();
  }
  if (compressed.length !== expected) fail();
  const decoded = Buffer.alloc(header.height * rowBytes);
  for (let y = 0; y < header.height; y++) {
    const line = y * (rowBytes + 1);
    const filter = compressed[line];
    if (filter > 4) fail();
    const out = y * rowBytes;
    const up = out - rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= stride ? decoded[out + x - stride] : 0;
      const above = y > 0 ? decoded[up + x] : 0;
      const upperLeft = y > 0 && x >= stride ? decoded[up + x - stride] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = above;
      else if (filter === 3) predictor = Math.floor((left + above) / 2);
      else if (filter === 4) {
        const p = left + above - upperLeft;
        const da = Math.abs(p - left);
        const db = Math.abs(p - above);
        const dc = Math.abs(p - upperLeft);
        predictor = da <= db && da <= dc ? left : db <= dc ? above : upperLeft;
      }
      decoded[out + x] = (compressed[line + 1 + x] + predictor) & 255;
    }
  }
  return {
    kind: "RGB_PIXELS",
    width: header.width,
    height: header.height,
    stride,
    decoded,
  };
}

function pixelDistance(before, after) {
  if (before.kind !== "RGB_PIXELS" || after.kind !== "RGB_PIXELS")
    return { state: "UNSUPPORTED_PNG", changedPixels: null };
  if (before.width !== after.width || before.height !== after.height)
    return { state: "DIMENSION_MISMATCH", changedPixels: null };
  let changed = 0;
  const count = before.width * before.height;
  for (let i = 0; i < count; i++) {
    const a = i * before.stride;
    const b = i * after.stride;
    if (
      before.decoded[a] !== after.decoded[b] ||
      before.decoded[a + 1] !== after.decoded[b + 1] ||
      before.decoded[a + 2] !== after.decoded[b + 2] ||
      (before.stride === 4 ? before.decoded[a + 3] : 255) !==
        (after.stride === 4 ? after.decoded[b + 3] : 255)
    )
      changed++;
  }
  return {
    state: changed === 0 ? "PIXEL_IDENTICAL" : "PIXEL_CHANGED",
    changedPixels: changed,
    comparedPixels: count,
  };
}

export function compareVisualReceipts(
  baselineReceipt,
  currentReceipt,
  baselineDirectory,
  currentDirectory,
) {
  const prior = receiptFiles(baselineReceipt, baselineDirectory);
  const current = receiptFiles(currentReceipt, currentDirectory);
  if (prior.timestamp >= current.timestamp) fail();
  const changes = [];
  let byteChanged = 0;
  let pixelsCompared = 0;
  let changedPixels = 0;
  let incomparable = 0;
  let styleUnverified = 0;
  let changedStyleRoutes = 0;
  for (const viewport of VIEWPORTS) {
    for (const route of ROUTES) {
      const key =
        viewport + "-" + (route === "/" ? "home" : route.slice(1)) + ".png";
      const old = prior.samples.get(key);
      const now = current.samples.get(key);
      if (!old || !now) fail();
      const styleComparable =
        old.observedStyles !== undefined && now.observedStyles !== undefined;
      if (!styleComparable) styleUnverified++;
      const changedStyleKeys = styleComparable
        ? STYLE_KEYS.filter(
            (key) => old.observedStyles[key] !== now.observedStyles[key],
          )
        : [];
      if (changedStyleKeys.length) changedStyleRoutes++;
      let result;
      if (old.sha === now.sha) {
        // A matching digest proves identical bytes, not a valid PNG.
        // Decode once to reject forged or unsupported identical images.
        if (decodePng(old.bytes).kind !== "RGB_PIXELS") {
          incomparable++;
          result = { state: "UNSUPPORTED_PNG", changedPixels: null };
        }
      } else {
        byteChanged++;
        result = pixelDistance(decodePng(old.bytes), decodePng(now.bytes));
        if (result.changedPixels === null) incomparable++;
        else {
          pixelsCompared += result.comparedPixels;
          changedPixels += result.changedPixels;
        }
      }
      if (result || changedStyleKeys.length)
        changes.push({
          viewport,
          path: route,
          ...(result ?? {
            state: "IDENTICAL_SCREENSHOT_BYTES",
            changedPixels: 0,
          }),
          changedStyleKeys,
          styleCompared: styleComparable,
        });
    }
  }
  return {
    baselineAt: baselineReceipt.checkedAt,
    sampledAt: currentReceipt.checkedAt,
    comparisonKind: "SAME_ROUTE_PRIVATE_SCREENSHOT_BYTES",
    comparedRoutes: 9,
    changedByteRoutes: byteChanged,
    unchangedByteRoutes: 9 - byteChanged,
    changedPixels,
    pixelsCompared,
    incomparableRoutes: incomparable,
    observedStyleComparedRoutes: 9 - styleUnverified,
    observedStyleUnverifiedRoutes: styleUnverified,
    changedStyleRoutes,
    changes,
    // The baseline is a prior observation, not a designer-approved image.
    pixelComparisonVerified: incomparable === 0,
    designBaselineVerified: false,
    visualApprovalGranted: false,
    reviewSuggested:
      changedPixels > 0 || incomparable > 0 || changedStyleRoutes > 0,
  };
}
