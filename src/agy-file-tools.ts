import {
  lstat,
  mkdir,
  open,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, extname, isAbsolute, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { AgyToolExecutionError } from "./agy-tool-schemas.js";

export interface InlineMediaItem {
  mimeType: string;
  data: string;
}

export interface FileToolExecutionOutput {
  text: string;
  images: InlineMediaItem[];
}

const MAX_READ_LINES = 800;
const MAX_READ_BYTES = 46_080;
const MAX_FILE_SIZE_BYTES = 100 * 1024 * 1024; // 100 MiB

function parseAbsoluteToolPath(rawPath: string): string {
  if (rawPath.startsWith("file://")) {
    try {
      return fileURLToPath(rawPath);
    } catch {
      // fall through
    }
  }
  if (!isAbsolute(rawPath)) {
    throw new AgyToolExecutionError(
      `declaring permissions: failed to parse path: ${rawPath} must be an absolute path: path is not absolute`,
    );
  }
  return rawPath;
}

function cleanDisplayPath(rawPath: string): string {
  const cleaned = normalize(rawPath);
  if (cleaned.length > 1 && cleaned.endsWith("/")) {
    return cleaned.slice(0, -1);
  }
  return cleaned;
}

function sniffMultimodalMime(buf: Buffer, filePath: string): string | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf.length >= 6
    && buf[0] === 0x47
    && buf[1] === 0x49
    && buf[2] === 0x46
    && buf[3] === 0x38
    && (buf[4] === 0x37 || buf[4] === 0x39)
    && buf[5] === 0x61
  ) {
    return "image/gif";
  }
  if (
    buf.length >= 12
    && buf.toString("ascii", 0, 4) === "RIFF"
    && buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return "image/bmp";
  }
  if (
    buf.length >= 4
    && ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00)
      || (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a))
  ) {
    return "image/tiff";
  }
  if (buf.length >= 5 && buf.toString("ascii", 0, 5) === "%PDF-") {
    return "application/pdf";
  }
  if (
    buf.length >= 12
    && buf.toString("ascii", 0, 4) === "RIFF"
    && buf.toString("ascii", 8, 12) === "WAVE"
  ) {
    return "audio/wav";
  }
  if (
    (buf.length >= 3 && buf.toString("ascii", 0, 3) === "ID3")
    || (buf.length >= 2 && buf[0] === 0xff && (buf[1] === 0xfb || buf[1] === 0xf3 || buf[1] === 0xf2))
  ) {
    return "audio/mpeg";
  }
  // ISO BMFF (MP4 / MOV / 3GP)
  if (buf.length >= 12 && buf.toString("ascii", 4, 8) === "ftyp") {
    const brand = buf.toString("ascii", 8, 12);
    if (brand === "heic" || brand === "heix" || brand === "mif1") {
      return null;
    }
    const ext = extname(filePath).toLowerCase();
    if (ext === ".mov" || ext === ".qt") return "video/quicktime";
    if (ext === ".mp4" || ext === ".m4a") return "video/mp4";
    if (ext === ".m4v") return "video/x-m4v";
    if (ext === ".3gp") return "video/3gpp";
    if (ext === "" || ext === ".txt" || ext === ".bin" || ext === ".dat") return null;
    return "video/mp4";
  }
  return null;
}

function decodeTextStrict(buf: Buffer, filePath: string): string {
  // UTF-16 BOM support
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder("utf-16le", { fatal: true }).decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder("utf-16be", { fatal: true }).decode(buf.subarray(2));
  }
  if (buf.includes(0x00)) {
    throw new AgyToolExecutionError(
      `file "${filePath}" appears to be a binary file (application/octet-stream, ${buf.length} bytes) and cannot be read as text`,
    );
  }
  try {
    let text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    if (text.charCodeAt(0) === 0xfeff) {
      text = text.slice(1);
    }
    return text;
  } catch {
    throw new AgyToolExecutionError(
      `file "${filePath}" appears to be a binary file (text/plain; charset=utf-8, ${buf.length} bytes) and cannot be read as text`,
    );
  }
}

function sliceUtf8RenderedBlob(
  blob: string,
  offset: number,
  maxBytes: number,
): { body: string; blobLen: number; sliceEnd: number; truncated: boolean } {
  const blobBuf = Buffer.from(blob, "utf8");
  const blobLen = blobBuf.length;
  if (offset === 0 && blobLen <= maxBytes) {
    return { body: blob, blobLen, sliceEnd: blobLen, truncated: false };
  }
  const truncated = offset + maxBytes < blobLen;
  let sliceEnd = truncated ? offset + maxBytes : blobLen;
  if (truncated) {
    while (sliceEnd > offset && (blobBuf[sliceEnd]! & 0xc0) === 0x80) {
      sliceEnd -= 1;
    }
  }
  let start = offset;
  let leadingReplacement = "";
  if (start < sliceEnd && (blobBuf[start]! & 0xc0) === 0x80) {
    leadingReplacement = "\uFFFD";
    while (start < sliceEnd && (blobBuf[start]! & 0xc0) === 0x80) {
      start += 1;
    }
  }
  const body = leadingReplacement + blobBuf.subarray(start, sliceEnd).toString("utf8");
  return { body, blobLen, sliceEnd, truncated };
}

export async function executeReadFile(args: Record<string, unknown>): Promise<FileToolExecutionOutput> {
  const rawPath = String(args.Path ?? "");
  if (rawPath === "") {
    throw new AgyToolExecutionError("Path is required");
  }
  const resolvedPath = parseAbsoluteToolPath(rawPath);

  const startLineArg = typeof args.StartLine === "number" ? args.StartLine : undefined;
  const endLineArg = typeof args.EndLine === "number" ? args.EndLine : undefined;
  const byteOffsetArg = typeof args.ByteOffset === "number" ? args.ByteOffset : undefined;

  if (startLineArg !== undefined && startLineArg < 1) {
    throw new AgyToolExecutionError(`invalid StartLine ${startLineArg}: must be at least 1`);
  }
  if (endLineArg !== undefined && endLineArg < 1) {
    throw new AgyToolExecutionError(`invalid EndLine ${endLineArg}: must be at least 1`);
  }
  if (startLineArg !== undefined && endLineArg !== undefined && startLineArg > endLineArg) {
    throw new AgyToolExecutionError(
      `invalid line range: StartLine ${startLineArg} is greater than EndLine ${endLineArg}`,
    );
  }
  if (byteOffsetArg !== undefined && byteOffsetArg < 0) {
    throw new AgyToolExecutionError(`invalid ByteOffset ${byteOffsetArg}: must be non-negative`);
  }

  let st;
  try {
    st = await stat(resolvedPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new AgyToolExecutionError("file does not exist");
    }
    if (code === "ENOTDIR") {
      throw new AgyToolExecutionError(`failed to access file: stat ${resolvedPath}: not a directory`);
    }
    if (code === "EACCES" || code === "EPERM") {
      throw new AgyToolExecutionError(`failed to access file: stat ${resolvedPath}: permission denied`);
    }
    throw new AgyToolExecutionError(
      `failed to access file: stat ${resolvedPath}: ${(err as Error).message}`,
    );
  }

  if (st.isDirectory()) {
    throw new AgyToolExecutionError("path is a directory, not a file");
  }
  if (!st.isFile()) {
    throw new AgyToolExecutionError("path is a device, pipe, or socket, not a standard file");
  }
  if (st.size > MAX_FILE_SIZE_BYTES) {
    const mb = (st.size / (1024 * 1024)).toFixed(1);
    throw new AgyToolExecutionError(
      `cannot read "${resolvedPath}": file size (${st.size} bytes / ${mb} MB) exceeds the 100 MB limit`,
    );
  }

  let raw: Buffer;
  try {
    raw = await readFile(resolvedPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") {
      throw new AgyToolExecutionError(`failed to read file: open ${resolvedPath}: permission denied`);
    }
    throw new AgyToolExecutionError(`failed to read file: ${(err as Error).message}`);
  }

  if (raw.length === 0) {
    return {
      text: "File is empty",
      images: [],
    };
  }

  const mediaMime = sniffMultimodalMime(raw, resolvedPath);
  if (mediaMime) {
    return {
      text: `Showing binary file of type ${mediaMime}`,
      images: [{ mimeType: mediaMime, data: raw.toString("base64") }],
    };
  }

  let text = decodeTextStrict(raw, resolvedPath);
  if (text === "") {
    return {
      text: "File is empty",
      images: [],
    };
  }

  const trailingNewline = text.endsWith("\n");
  if (trailingNewline) {
    text = text.slice(0, -1);
  }
  const lines = text.split("\n");
  const total = lines.length;

  const start = Math.min(startLineArg ?? 1, total);
  let end = endLineArg !== undefined ? Math.min(endLineArg, total) : total;
  end = Math.min(end, start + MAX_READ_LINES - 1);

  const rendered: string[] = [];
  for (let i = start; i <= end; i += 1) {
    rendered.push(`${i}: ${lines[i - 1]!}`);
  }
  const blob = rendered.join("\n");
  const offset = byteOffsetArg ?? 0;
  const blobByteLen = Buffer.byteLength(blob, "utf8");
  if (offset > blobByteLen) {
    throw new AgyToolExecutionError(
      `invalid ByteOffset: offset ${offset} is beyond the content length (${blobByteLen} bytes) of lines ${start}-${end}`,
    );
  }

  const sliced = sliceUtf8RenderedBlob(blob, offset, MAX_READ_BYTES);
  const blobLen = sliced.blobLen;
  const truncated = sliced.truncated;
  const sliceEnd = sliced.sliceEnd;
  let body = sliced.body;

  if (!truncated && !trailingNewline && end === total) {
    body += "\n(no newline at end of file)";
  }

  let header: string;
  if (offset === 0 && !truncated) {
    header = `Showing lines ${start}-${end} of ${total}`;
  } else {
    header =
      `Partial read (lines ${start}-${end} of ${total}). ` +
      `Showing bytes ${offset}-${sliceEnd} of ${blobLen} in this line range`;
    if (truncated) {
      header +=
        `, truncated at the 46080-byte limit. To read the rest of this line range, call this tool again with the same StartLine and EndLine and ByteOffset=${sliceEnd}`;
    }
    header += ".";
  }

  return {
    text: `${header}\n${body}`,
    images: [],
  };
}

async function writeInPlacePreservingMode(filePath: string, data: Buffer): Promise<void> {
  const fh = await open(filePath, "r+");
  try {
    await fh.truncate(0);
    await fh.write(data, 0, data.length, 0);
  } finally {
    await fh.close();
  }
}

export async function executeWriteFile(args: Record<string, unknown>): Promise<FileToolExecutionOutput> {
  const rawPath = String(args.Path ?? "");
  const targetPath = parseAbsoluteToolPath(rawPath);
  const cleanPath = cleanDisplayPath(targetPath);
  const content = String(args.Content ?? "");
  const overwrite = args.Overwrite === true;
  const append = args.Append === true;

  if (overwrite && append) {
    throw new AgyToolExecutionError("Overwrite and Append cannot both be true");
  }

  let existingStat = null;
  try {
    existingStat = await stat(cleanPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      if (code === "ENOTDIR") {
        throw new AgyToolExecutionError(`mkdir ${dirname(cleanPath)}: not a directory`);
      }
      if (code === "EACCES" || code === "EPERM") {
        throw new AgyToolExecutionError(`open ${rawPath}: permission denied`);
      }
      throw new AgyToolExecutionError((err as Error).message);
    }
  }

  if (existingStat?.isDirectory()) {
    throw new AgyToolExecutionError(`${rawPath} is a directory, not a file`);
  }

  const parentDir = dirname(cleanPath);
  try {
    await mkdir(parentDir, { recursive: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOTDIR" || code === "EEXIST") {
      throw new AgyToolExecutionError(`mkdir ${parentDir}: not a directory`);
    }
    throw new AgyToolExecutionError(`mkdir ${parentDir}: ${(err as Error).message}`);
  }

  if (existingStat) {
    if (!overwrite && !append) {
      throw new AgyToolExecutionError(
        `${rawPath} already exists. To overwrite it, retry with Overwrite=true. To edit it, view its contents first and use a code edit tool. Otherwise, choose a different file name`,
      );
    }

    try {
      if (append) {
        if (content !== "") {
          const existingBytes = await readFile(cleanPath);
          const prefix =
            existingBytes.length > 0 && existingBytes[existingBytes.length - 1] !== 0x0a ? "\n" : "";
          const merged = Buffer.concat([existingBytes, Buffer.from(prefix + content, "utf8")]);
          await writeInPlacePreservingMode(cleanPath, merged);
        }
      } else {
        await writeInPlacePreservingMode(cleanPath, Buffer.from(content, "utf8"));
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EACCES" || code === "EPERM") {
        throw new AgyToolExecutionError(`open ${rawPath}: permission denied`);
      }
      throw new AgyToolExecutionError((err as Error).message);
    }
  } else {
    try {
      await writeFile(cleanPath, Buffer.from(content, "utf8"));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EACCES" || code === "EPERM") {
        throw new AgyToolExecutionError(`open ${rawPath}: permission denied`);
      }
      throw new AgyToolExecutionError((err as Error).message);
    }
  }

  return {
    text: "Created file.",
    images: [],
  };
}

type EolMode = "lf" | "crlf" | "mixed" | "raw";

function detectEolMode(content: string): EolMode {
  if (!content.includes("\n")) return "raw";
  let lfCount = 0;
  let crlfCount = 0;
  let isolatedCr = false;
  for (let i = 0; i < content.length; i += 1) {
    if (content[i] === "\r" && content[i + 1] !== "\n") isolatedCr = true;
    if (content[i] === "\n") {
      lfCount += 1;
      if (i > 0 && content[i - 1] === "\r") crlfCount += 1;
    }
  }
  if (isolatedCr) return "mixed";
  if (crlfCount === lfCount) return "crlf";
  if (crlfCount === 0) return "lf";
  return "mixed";
}

function findNonOverlappingIndices(hay: string, needle: string): number[] {
  const hits: number[] = [];
  if (!needle) return hits;
  let idx = 0;
  while (idx <= hay.length - needle.length) {
    const found = hay.indexOf(needle, idx);
    if (found < 0) break;
    hits.push(found);
    idx = found + needle.length;
  }
  return hits;
}

interface EditSpec {
  label: string;
  target: string;
  replacement: string;
}

/**
 * Mirrors `agy 1.5.25`'s edit_file argument branching: a non-empty `Edits`
 * array selects the multi-edit path, and an empty array is equivalent to
 * omitting it (legacy Target/Replacement path).
 */
function collectEditSpecs(args: Record<string, unknown>): { specs: EditSpec[]; multi: boolean } {
  const rawEdits = args.Edits;
  const edits = Array.isArray(rawEdits) ? rawEdits : [];
  const legacyTarget = String(args.Target ?? "");
  const legacyReplacement = String(args.Replacement ?? "");

  if (edits.length > 0) {
    if (legacyTarget !== "" || legacyReplacement !== "") {
      throw new AgyToolExecutionError("set either Edits or Target and Replacement, not both");
    }
    return {
      multi: true,
      specs: edits.map((raw, index) => {
        const edit = (raw ?? {}) as Record<string, unknown>;
        return {
          label: `edit ${index + 1}`,
          target: String(edit.Target ?? ""),
          replacement: String(edit.Replacement ?? ""),
        };
      }),
    };
  }

  if (legacyTarget === "") {
    throw new AgyToolExecutionError("Target must not be empty");
  }
  return { multi: false, specs: [{ label: "edit", target: legacyTarget, replacement: legacyReplacement }] };
}

/** Builds the CRLF-normalized haystack plus a haystack-index -> raw-index map. */
function buildHaystack(raw: string): { hay: string; indexMap: Int32Array } {
  const hay = raw.replace(/\r\n/g, "\n");
  const indexMap = new Int32Array(hay.length + 1);
  let r = 0;
  for (let i = 0; i <= hay.length; i += 1) {
    indexMap[i] = r;
    if (i < hay.length) {
      if (hay[i] === "\n" && raw[r] === "\r" && raw[r + 1] === "\n") {
        r += 2;
      } else {
        r += 1;
      }
    }
  }
  return { hay, indexMap };
}

interface EditableText {
  text: string;
  encode(text: string): Buffer;
}

function encodeUtf16Be(text: string): Buffer {
  const le = Buffer.from(text, "utf16le");
  return Buffer.from(le).swap16();
}

/** Decodes a file for editing while preserving its UTF-8/UTF-16 BOM encoding. */
function decodeEditableText(raw: Buffer): EditableText {
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(raw.subarray(3));
    return {
      text,
      encode: (value) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(value, "utf8")]),
    };
  }
  if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) {
    const text = new TextDecoder("utf-16le", { fatal: true }).decode(raw.subarray(2));
    return {
      text,
      encode: (value) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(value, "utf16le")]),
    };
  }
  if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    const text = new TextDecoder("utf-16be", { fatal: true }).decode(raw.subarray(2));
    return {
      text,
      encode: (value) => Buffer.concat([Buffer.from([0xfe, 0xff]), encodeUtf16Be(value)]),
    };
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(raw), encode: (value) => Buffer.from(value, "utf8") };
  } catch {
    throw new AgyToolExecutionError(
      "failed to read file: while decoding file, failed to detect charset with sufficient confidence",
    );
  }
}

function splitLineTokens(s: string): string[] {
  return s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function computeLineDiffCounts(oldStr: string, newStr: string): { added: number; removed: number } {
  const a = splitLineTokens(oldStr);
  const b = splitLineTokens(newStr);
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0) {
    return { added: m, removed: n };
  }
  // Trim unchanged prefix/suffix lines first so localized edits in large files
  // run in O(n) instead of O(n*m).
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) {
    suffix += 1;
  }
  const an = n - prefix - suffix;
  const bm = m - prefix - suffix;
  if (an === 0 || bm === 0) {
    return { added: bm, removed: an };
  }
  // Exact O(an*bm) LCS on the changed middle slice; bounded fallback if very large
  if (an * bm > 25_000_000) {
    return { added: bm, removed: an };
  }
  let prev = new Uint32Array(bm + 1);
  let cur = new Uint32Array(bm + 1);
  for (let i = 1; i <= an; i += 1) {
    const ai = a[prefix + i - 1];
    for (let j = 1; j <= bm; j += 1) {
      cur[j] = ai === b[prefix + j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, cur[j - 1]!);
    }
    const tmp = prev;
    prev = cur;
    cur = tmp;
    cur.fill(0);
  }
  const midCommon = prev[bm]!;
  return { added: bm - midCommon, removed: an - midCommon };
}

export async function executeEditFile(args: Record<string, unknown>): Promise<FileToolExecutionOutput> {
  const rawPath = String(args.Path ?? "");
  const resolvedPath = parseAbsoluteToolPath(rawPath);
  const cleanPath = cleanDisplayPath(resolvedPath);
  const { specs, multi } = collectEditSpecs(args);

  let lst;
  try {
    lst = await lstat(cleanPath);
  } catch {
    throw new AgyToolExecutionError(
      `${cleanPath} does not exist; the file may have been moved, renamed, or deleted`,
    );
  }

  let st;
  try {
    st = await stat(cleanPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new AgyToolExecutionError(
        `${cleanPath} does not exist; the file may have been moved, renamed, or deleted`,
      );
    }
    if (code === "EACCES" || code === "EPERM") {
      throw new AgyToolExecutionError(`open ${cleanPath}: permission denied`);
    }
    throw new AgyToolExecutionError((err as Error).message);
  }

  // agy treats a symlink that does not resolve to a regular file as missing.
  if (lst.isSymbolicLink() && !st.isFile()) {
    throw new AgyToolExecutionError(
      `${cleanPath} does not exist; the file may have been moved, renamed, or deleted`,
    );
  }

  if (st.isDirectory()) {
    throw new AgyToolExecutionError(`${cleanPath} is a directory, not a file`);
  }
  if (!st.isFile()) {
    throw new AgyToolExecutionError(`${cleanPath} is a device, pipe, or socket, not a standard file`);
  }

  let rawBytes: Buffer;
  try {
    rawBytes = await readFile(cleanPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") {
      throw new AgyToolExecutionError(`open ${cleanPath}: permission denied`);
    }
    throw new AgyToolExecutionError(`failed to read file: ${(err as Error).message}`);
  }

  const decoded = decodeEditableText(rawBytes);
  const content = decoded.text;

  const mode = detectEolMode(content);
  const { hay, indexMap } = buildHaystack(content);

  interface ActiveSpec {
    spec: EditSpec;
    index: number;
  }

  const failures: { at: number; text: string }[] = [];
  const ranges: { specIndex: number; start: number; end: number }[] = [];
  const byTarget = new Map<string, { spec: EditSpec; index: number }[]>();
  specs.forEach((spec, index) => {
    const group = byTarget.get(spec.target);
    if (group) group.push({ spec, index });
    else byTarget.set(spec.target, [{ spec, index }]);
  });

  const activeSpecs: ActiveSpec[] = [];
  for (const group of byTarget.values()) {
    const replacements = new Set(group.map((entry) => entry.spec.replacement));
    if (replacements.size > 1) {
      const first = group[0]!;
      const second = group[1]!;
      failures.push({
        at: first.index,
        text: `edits ${first.index + 1} and ${second.index + 1} have the same Target but different Replacements; keep one`,
      });
      continue;
    }
    const entry = group[0]!;
    const needle = entry.spec.target.replace(/\r\n/g, "\n");
    const hits = findNonOverlappingIndices(hay, needle);
    if (hits.length === 0) {
      const notFound = "target content not found in the file; the Target must exactly match existing file text, including whitespace";
      failures.push({
        at: entry.index,
        text: multi ? `${entry.spec.label}: ${notFound}` : notFound,
      });
      continue;
    }
    const specRanges = hits.map((start) => ({ start, end: start + needle.length }));
    activeSpecs.push({ spec: entry.spec, index: entry.index });
    for (const range of specRanges) {
      ranges.push({ specIndex: entry.index, start: range.start, end: range.end });
    }
  }

  const lineAt = (pos: number): number => {
    let line = 1;
    for (let i = 0; i < pos; i += 1) {
      if (hay.charCodeAt(i) === 10) line += 1;
    }
    return line;
  };

  const conflictFailures: string[] = [];
  const reportedConflicts = new Set<string>();
  const byIndex = new Map(activeSpecs.map((entry) => [entry.index, entry]));
  const orderedRanges = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < orderedRanges.length; i += 1) {
    const previous = orderedRanges[i - 1]!;
    const current = orderedRanges[i]!;
    if (previous.specIndex === current.specIndex || current.start >= previous.end) continue;
    const first = byIndex.get(previous.specIndex)!;
    const second = byIndex.get(current.specIndex)!;
    const lo = Math.min(first.index, second.index);
    const hi = Math.max(first.index, second.index);
    const key = `${lo}:${hi}`;
    if (reportedConflicts.has(key)) continue;
    reportedConflicts.add(key);

    const firstInSecond = second.spec.target.includes(first.spec.target);
    const secondInFirst = first.spec.target.includes(second.spec.target);
    if (firstInSecond && !secondInFirst) {
      conflictFailures.push(
        `edit ${first.index + 1}'s Target is inside edit ${second.index + 1}'s Target (line ${lineAt(previous.start)}); make edit ${first.index + 1}'s change in edit ${second.index + 1}'s Replacement and remove edit ${first.index + 1}`,
      );
    } else if (secondInFirst && !firstInSecond) {
      conflictFailures.push(
        `edit ${second.index + 1}'s Target is inside edit ${first.index + 1}'s Target (line ${lineAt(current.start)}); make edit ${second.index + 1}'s change in edit ${first.index + 1}'s Replacement and remove edit ${second.index + 1}`,
      );
    } else {
      conflictFailures.push(
        `edits ${lo + 1} and ${hi + 1} overlap at line ${lineAt(current.start)}; combine them into one edit`,
      );
    }
  }

  failures.sort((a, b) => a.at - b.at);
  const allFailures = [...failures.map((failure) => failure.text), ...conflictFailures];

  if (allFailures.length > 0) {
    throw new AgyToolExecutionError(
      `no edits were applied; fix these and send all the edits again:\n${allFailures.map((text) => `- ${text}`).join("\n")}`,
    );
  }

  const normalizeReplacement = (value: string): string => {
    if (mode === "crlf") return value.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
    if (mode === "lf") return value.replace(/\r\n/g, "\n");
    return value;
  };

  let out = content;
  for (const range of [...ranges].sort((a, b) => b.start - a.start)) {
    const rawStart = indexMap[range.start]!;
    const rawEnd = indexMap[range.end]!;
    out = out.slice(0, rawStart) + normalizeReplacement(specs[range.specIndex]!.replacement) + out.slice(rawEnd);
  }

  const totalReplacements = ranges.length;
  const firstRawIdx = Math.min(...ranges.map((range) => indexMap[range.start]!));
  let startLine = 1;
  for (let i = 0; i < firstRawIdx; i += 1) {
    if (content[i] === "\n") startLine += 1;
  }

  const { added, removed } = computeLineDiffCounts(content, out);

  try {
    await writeInPlacePreservingMode(cleanPath, decoded.encode(out));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") {
      throw new AgyToolExecutionError(`open ${cleanPath}: permission denied`);
    }
    throw new AgyToolExecutionError((err as Error).message);
  }

  if (multi) {
    const editNoun = activeSpecs.length === 1 ? "edit" : "edits";
    const replacementNoun = totalReplacements === 1 ? "replacement" : "replacements";
    return {
      text: `Applied ${activeSpecs.length} ${editNoun} (${totalReplacements} ${replacementNoun}) in ${cleanPath} (+${added}/-${removed} lines).`,
      images: [],
    };
  }
  const noun = totalReplacements === 1 ? "replacement" : "replacements";
  return {
    text: `Made ${totalReplacements} ${noun} in ${cleanPath} starting at line ${startLine} (+${added}/-${removed} lines).`,
    images: [],
  };
}
