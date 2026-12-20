import { randomUUID } from "node:crypto";
import { lstat, mkdir, rename, unlink, utimes } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { CountryIndex } from "./country-index.js";
import { resolvePersistentStorageRoot } from "../../../scripts/storage/persistent-storage-root.mjs";
import { acquirePersistentSnapshotLock } from "../storage/persistent-snapshot-lock.js";

type Action = "install" | "update" | "remove";
type Download = (url: string, options: RequestInit) => Promise<Response>;
type Failure = "connection" | "file" | "storage" | "unavailable";
function edition(now: Date, offset = 0) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1))
    .toISOString()
    .slice(0, 7);
}
async function inspect(file: string, dir = false) {
  const entry = await lstat(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return undefined;
    throw e;
  });
  if (
    entry &&
    (entry.isSymbolicLink() || !(dir ? entry.isDirectory() : entry.isFile()))
  )
    throw Error("UNSAFE_LOCATION");
  return entry;
}
export class CountryLibrary {
  private revision = randomUUID();
  private busy = true;
  private installed = false;
  private month = "";
  private issue: Failure | null = null;
  private failure: Failure = "storage";
  readonly ready: Promise<void>;
  constructor(
    private readonly index: CountryIndex,
    private readonly reset: () => void,
    private readonly customFile = process.env.BONNI_COUNTRY_CSV || "",
    private readonly root: () => string = resolvePersistentStorageRoot,
    private readonly download: Download = globalThis.fetch,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.ready = this.restore()
      .catch(() => {
        this.issue = "storage";
      })
      .finally(() => {
        this.busy = false;
      });
  }
  private async location(write: boolean) {
    const base = this.root();
    const system = join(base, "system"),
      dir = join(system, "country-protection");
    for (const folder of [base, system, dir]) {
      if (!(await inspect(folder, true))) {
        if (!write) return;
        await mkdir(folder, { mode: 0o700, recursive: folder === base }).catch(
          (e: NodeJS.ErrnoException) => {
            if (e.code !== "EEXIST") throw e;
          },
        );
        if (!(await inspect(folder, true))) throw Error("STORAGE");
      }
    }
    const file = join(dir, "dbip-country-lite.csv.gz");
    return { base, dir, file, stat: await inspect(file) };
  }
  private async restore() {
    if (this.customFile) {
      await this.index.load(this.customFile);
      if (this.index.state !== "ready") this.issue = "file";
      return;
    }
    const loc = await this.location(false);
    if (!loc?.stat) return;
    this.installed = true;
    this.month = edition(loc.stat.mtime);
    const saved = new CountryIndex();
    await saved.load(loc.file);
    if (!saved.suitable()) {
      this.issue = "file";
      this.index.state = "error";
      return;
    }
    this.index.activate(saved);
  }
  status() {
    return {
      mode: this.customFile ? "custom" : "managed",
      revision: this.revision,
      installed: this.installed,
      busy: this.busy,
      edition: this.month,
      updateDue: this.installed && this.month < edition(this.now()),
      problem: this.issue,
    };
  }
  private async transfer(path: string) {
    this.failure = "connection";
    const today = this.now();
    const stop = AbortSignal.timeout(45000);
    for (const offset of [0, -1]) {
      const target = edition(today, offset);
      if (this.month && target < this.month) break;
      const response = await this.download(
        "https://download.db-ip.com/free/dbip-country-lite-" +
          target +
          ".csv.gz",
        {
          redirect: "error",
          credentials: "omit",
          signal: stop,
          headers: { "accept-encoding": "identity" },
        },
      );
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        if (response.status === 404 && offset === 0) continue;
        throw Error("COUNTRY_DOWNLOAD");
      }
      const max = 48 * 1024 * 1024;
      if (Number(response.headers.get("content-length")) > max) {
        await response.body.cancel();
        this.failure = "file";
        throw Error("SIZE");
      }
      let size = 0;
      const bound = new Transform({
        transform(chunk: Buffer, _enc, next) {
          size += chunk.length;
          if (size > max) return next(Error("SIZE"));
          next(null, chunk);
        },
      });
      const sink = createWriteStream(path, { flags: "wx", mode: 0o600 });
      sink.on("error", (e: NodeJS.ErrnoException) => {
        if (
          ["ENOSPC", "EPERM", "EACCES", "EROFS", "EDQUOT"].includes(
            e.code || "",
          )
        )
          this.failure = "storage";
      });
      await pipeline(
        Readable.fromWeb(
          response.body as import("node:stream/web").ReadableStream<Uint8Array>,
        ),
        bound,
        sink,
        { signal: stop },
      );
      this.failure = "file";
      const next = new CountryIndex();
      await next.load(path);
      if (!next.suitable()) throw Error("FORMAT");
      this.failure = "storage";
      const stamp = new Date(target + "-01T00:00:00Z");
      await utimes(path, stamp, stamp);
      return { target, next };
    }
    this.failure = "unavailable";
    throw Error("EDITION");
  }
  async change(action: Action, revision: string) {
    if (
      this.customFile ||
      this.busy ||
      revision !== this.revision ||
      !(this.installed ? ["remove", "update"] : ["install"]).includes(action)
    )
      return false;
    this.busy = true;
    this.issue = null;
    this.failure = "storage";
    this.revision = randomUUID();
    let temp = "";
    try {
      const loc = await this.location(true);
      if (!loc || !!loc.stat !== this.installed) throw Error("STATE");
      temp =
        action === "remove"
          ? ""
          : join(loc.dir, ".download-" + randomUUID() + ".csv.gz");
      const candidate = temp ? await this.transfer(temp) : null;
      const unlock = await acquirePersistentSnapshotLock({
        root: loc.base,
        waitMs: 1500,
        operation: "country-protection",
      });
      try {
        const latest = await inspect(loc.file);
        if (
          loc.stat?.ino !== latest?.ino ||
          loc.stat?.ctimeMs !== latest?.ctimeMs
        )
          throw Error("CHANGED");
        if (candidate) {
          await rename(temp, loc.file);
          temp = "";
          this.index.activate(candidate.next);
          this.installed = true;
          this.month = candidate.target;
        } else {
          await unlink(loc.file);
          this.index.activate(new CountryIndex());
          this.installed = false;
          this.month = "";
          this.reset();
        }
      } finally {
        await unlock();
      }
      return true;
    } catch {
      this.issue = this.failure;
      return false;
    } finally {
      if (temp) await unlink(temp).catch(() => {});
      this.busy = false;
    }
  }
}
