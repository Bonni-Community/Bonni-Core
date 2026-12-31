import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createGunzip } from "node:zlib";
import { isAbsolute } from "node:path";
import { isIP, SocketAddress } from "node:net";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";

export function canonicalAddress(ip: unknown) {
  if (typeof ip !== "string" || ip.length > 100) return "unknown";
  const family = isIP(ip);
  if (!family) return "unknown";
  if (family === 4) return ip;
  const normalized = new SocketAddress({
    address: ip,
    family: "ipv6",
  }).address.toLowerCase();
  return /^::ffff:\d+\./.test(normalized) ? normalized.slice(7) : normalized;
}
function numeric(address: string) {
  const family = isIP(address);
  if (family === 4)
    return BigInt(address.split(".").reduce((n, s) => n * 256 + Number(s), 0));
  if (family !== 6 || address.includes("%")) throw Error("INVALID_ADDRESS");
  const ip = address.replace(/\d+\.\d+\.\d+\.\d+$/, (suffix) => {
    const v = suffix.split(".").map(Number);
    return (
      (v[0] * 256 + v[1]).toString(16) + ":" + (v[2] * 256 + v[3]).toString(16)
    );
  });
  const [a, b] = ip.split("::");
  const left = a ? a.split(":") : [],
    right = b ? b.split(":") : [];
  return BigInt(
    "0x" +
      [
        ...left,
        ...Array<string>(8 - left.length - right.length).fill("0"),
        ...right,
      ]
        .map((x) => x.padStart(4, "0"))
        .join(""),
  );
}
type Range = { start: bigint; end: bigint; code: string };
export type CountryState = "off" | "loading" | "ready" | "error";
export class CountryIndex {
  state: CountryState = "off";
  private v4: Range[] = [];
  private v6: Range[] = [];
  suitable() {
    return (
      this.state === "ready" &&
      this.v4.length > 0 &&
      this.v6.length > 0 &&
      this.v4.length + this.v6.length >= 100000 &&
      new Set(this.v4.map((r) => r.code)).size >= 50
    );
  }
  activate(source: CountryIndex) {
    this.v4 = source.v4;
    this.v6 = source.v6;
    this.state = source.state;
  }
  async load(file: string) {
    this.state = "loading";
    try {
      if (!isAbsolute(file)) throw Error();
      const f = await stat(file);
      if (!f.isFile() || f.size > 96 * 1024 * 1024) throw Error();
      const v4: Range[] = [],
        v6: Range[] = [];
      let total = 0,
        tail = 0;
      const stream = new Transform({
        transform(chunk: Buffer, _enc, next) {
          total += chunk.length;
          if (total > 96 * 1024 * 1024) return next(Error("COUNTRY_SIZE"));
          for (const byte of chunk) {
            if (byte === 10 || byte === 13) tail = 0;
            else if (++tail > 180) return next(Error("COUNTRY_LINE"));
          }
          next(null, chunk);
        },
      });
      const source = createReadStream(file);
      const pipe = (
        file.endsWith(".gz")
          ? pipeline(source, createGunzip(), stream)
          : pipeline(source, stream)
      ).catch(() => false);
      const lines = createInterface({ input: stream, crlfDelay: Infinity });
      let size = 0;
      try {
        for await (const text of lines) {
          if ((v4.length + v6.length) % 4096 === 4095)
            await new Promise<void>((done) => setImmediate(done));
          if (!text.trim()) continue;
          if (
            text.length > 168 ||
            (size += text.length) > 96 * 1024 * 1024 ||
            v4.length + v6.length >= 1200000
          )
            throw Error();
          const fields = text
            .split(",")
            .map((s) => s.trim().replace(/^"([^"]+)"$/, "$1"));
          const [a, b, code] = fields;
          if (
            fields.length !== 3 ||
            !isIP(a) ||
            isIP(a) !== isIP(b) ||
            !/^[A-Z]{2}$/.test(code)
          )
            throw Error();
          const start = numeric(a),
            end = numeric(b);
          if (start > end) throw Error();
          (isIP(a) === 4 ? v4 : v6).push({ start, end, code });
        }
      } finally {
        stream.destroy();
        lines.close();
      }
      if ((await pipe) === false || v4.length + v6.length === 0) throw Error();
      for (const rows of [v4, v6]) {
        rows.sort((a, b) =>
          a.start < b.start ? -1 : a.start > b.start ? 1 : 0,
        );
        for (let i = 1; i < rows.length; i++)
          if (rows[i - 1].end >= rows[i].start) throw Error();
      }
      this.v4 = v4;
      this.v6 = v6;
      this.state = "ready";
    } catch {
      this.v4 = [];
      this.v6 = [];
      this.state = "error";
    }
  }
  lookup(ip: string) {
    if (
      this.state !== "ready" ||
      ip === "unknown" ||
      /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|::1$|::$|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/i.test(
        ip,
      )
    )
      return;
    if (!isIP(ip) || ip.includes("%")) return;
    const value = numeric(ip),
      db = isIP(ip) === 4 ? this.v4 : this.v6;
    let low = 0,
      high = db.length - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1,
        r = db[mid];
      if (value < r.start) high = mid - 1;
      else if (value > r.end) low = mid + 1;
      else return r.code === "ZZ" || r.code === "XX" ? undefined : r.code;
    }
  }
}
