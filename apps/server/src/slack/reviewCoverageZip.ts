/**
 * Just enough zip reading for a CI artifact (`coverage`): list the entries, then inflate the few
 * a caller picks, each under a size cap. Stored and deflated entries only; no zip64.
 */
import { inflateRawSync } from "node:zlib";

const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const EOCD_SIG = 0x06054b50;
const MAX_ENTRIES = 20_000;

export interface ZipEntryInfo {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

function findEocd(buf: Buffer): number {
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  throw new Error("not a zip file");
}

/** Every file entry (folders left out), with names in forward-slash form. */
export function listZipEntries(buf: Buffer): ZipEntryInfo[] {
  if (buf.length < 22) throw new Error("not a zip file");
  const eocd = findEocd(buf);
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > buf.length) throw new Error("zip is corrupt");
  const out: ZipEntryInfo[] = [];
  let offset = cdOffset;
  for (let i = 0; i < Math.min(count, MAX_ENTRIES) && offset + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(offset) !== CENTRAL_SIG) break;
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const name = buf
      .subarray(offset + 46, offset + 46 + nameLen)
      .toString("utf8")
      .replace(/\\/g, "/");
    if (!name.endsWith("/")) {
      out.push({
        name,
        method: buf.readUInt16LE(offset + 10),
        compressedSize: buf.readUInt32LE(offset + 20),
        size: buf.readUInt32LE(offset + 24),
        localOffset: buf.readUInt32LE(offset + 42),
      });
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** One entry's text; throws when it is over `maxBytes`, encrypted or uses another method. */
export function readZipEntryText(buf: Buffer, entry: ZipEntryInfo, maxBytes: number): string {
  if (entry.size > maxBytes) throw new Error(`${entry.name} is over ${maxBytes} bytes`);
  const at = entry.localOffset;
  if (at + 30 > buf.length || buf.readUInt32LE(at) !== LOCAL_SIG) throw new Error("zip is corrupt");
  if (buf.readUInt16LE(at + 6) & 1) throw new Error(`${entry.name} is encrypted`);
  const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
  const data = buf.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return data.toString("utf8");
  if (entry.method === 8) {
    return inflateRawSync(data, { maxOutputLength: maxBytes }).toString("utf8");
  }
  throw new Error(`${entry.name} uses an unsupported compression method`);
}
