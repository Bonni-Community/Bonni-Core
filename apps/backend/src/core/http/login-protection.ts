import { createHmac, randomBytes } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { CountryLibrary } from "./country-library.js";
import { CountryIndex, canonicalAddress } from "./country-index.js";
type Code =
  | "repeated"
  | "account"
  | "source"
  | "surge"
  | "country"
  | "capacity";
type Entry = {
  at: number;
  code: Code;
  count: number;
  country?: string;
  until?: number;
};
type Counter = { times: number[]; until: number };
type Decision = { retry: number; finish: (status: number) => void };
type Minute = { minute: number; count: number };
export class LoginProtection {
  private readonly salt = randomBytes(32);
  private readonly recent = new Map<string, Counter>();
  private readonly traffic = new Map<string, Minute[]>();
  private successes: { country: string; at: number }[] = [];
  private incidents: Entry[] = [];
  private lastSweep = -Infinity;
  constructor(
    private index = new CountryIndex(),
    private now = () => Date.now(),
  ) {}
  private key(value: string) {
    return createHmac("sha256", this.salt).update(value).digest("hex");
  }
  private warn(code: Code, count: number, country?: string, until?: number) {
    const at = this.now();
    const old = this.incidents.find(
      (e) => e.code === code && e.country === country && e.at > at - 60000,
    );
    if (old) {
      old.count = Math.max(old.count, count);
      old.at = at;
      if (until) old.until = Math.max(old.until || 0, until);
      return;
    }
    this.incidents.unshift({ code, count, country, at, until });
    this.incidents.length = Math.min(24, this.incidents.length);
  }
  private read(key: string, at: number) {
    const c = this.recent.get(key);
    if (c) {
      c.times = c.times.filter((t) => t > at - 120000 && t <= at);
      if (!c.times.length && c.until <= at) {
        this.recent.delete(key);
        return;
      }
    }
    return c;
  }
  private increase(key: string, at: number, limit: number, duration: number) {
    const c = this.read(key, at) ?? { times: [], until: 0 };
    if (c.until > at || (!this.recent.has(key) && this.recent.size >= 20000))
      return 0;
    c.times.push(at);
    this.recent.set(key, c);
    const n = c.times.length;
    if (n >= limit) {
      c.until = at + duration;
      c.times = [];
    }
    return n;
  }
  private surge(country: string, at: number) {
    if (!country || this.successes.length < 5) return false;
    const fraction =
      this.successes.filter((s) => s.country === country).length /
      this.successes.length;
    const count = (this.traffic.get(country) || [])
      .filter((x) => x.minute > at - 60000)
      .reduce((n, t) => n + t.count, 0);
    return fraction < 0.05 && count >= 60;
  }
  observe(address: string) {
    const at = this.now(),
      country = this.index.lookup(canonicalAddress(address));
    if (!country) return;
    const times = (this.traffic.get(country) || []).filter(
      (t) => t.minute > at - 60000,
    );
    const minute = Math.floor(at / 1000) * 1000;
    if (times.at(-1)?.minute === minute) times[times.length - 1].count++;
    else times.push({ minute, count: 1 });
    this.traffic.set(country, times);
    if (this.surge(country, at))
      this.warn(
        "country",
        times.reduce((n, t) => n + t.count, 0),
        country,
      );
  }
  begin(
    address: string,
    kind: "login" | "login/2fa",
    value: unknown,
  ): Decision {
    const at = this.now();
    if (at - this.lastSweep > 30000) {
      for (const k of this.recent.keys()) this.read(k, at);
      this.lastSweep = at;
    }
    const ip = canonicalAddress(address),
      source = this.key("address:" + ip),
      country = this.index.lookup(ip);
    const subject =
      typeof value === "string" && value.trim()
        ? this.key(source + ":" + kind + ":" + value.trim().toLowerCase())
        : null;
    const until = Math.max(
      this.read(source, at)?.until || 0,
      subject ? this.read(subject, at)?.until || 0 : 0,
    );
    if (until > at)
      return { retry: Math.ceil((until - at) / 1000), finish: () => {} };
    let finished = false;
    return {
      retry: 0,
      finish: (status) => {
        if (finished) return;
        finished = true;
        const end = this.now();
        if (status >= 200 && status < 300) {
          if (subject && (this.read(subject, end)?.until ?? 0) <= end)
            this.recent.delete(subject);
          if (
            status === 200 &&
            country &&
            !this.successes.some(
              (s) => s.country === country && s.at > end - 60000,
            )
          ) {
            this.successes.push({ country, at: end });
            this.successes = this.successes.slice(-200);
          }
          return;
        }
        if (status !== 401 && status !== 403) return;
        const risk = !!country && this.surge(country, end);
        const limit = risk ? 3 : 20;
        const group = this.increase(source, end, limit, 60000);
        const single = subject ? this.increase(subject, end, 5, 120000) : 0;
        if (group >= limit)
          this.warn(risk ? "surge" : "source", group, country, end + 60000);
        else if (single >= 5)
          this.warn("account", single, country, end + 120000);
        else if (group >= 3) this.warn("repeated", group, country);
        if (this.recent.size >= 20000) this.warn("capacity", 1);
      },
    };
  }
  resetCountryProfile() {
    this.successes = [];
    this.traffic.clear();
    this.incidents = this.incidents.filter((e) => !e.country);
  }
  snapshot() {
    const at = this.now();
    const incidents = this.incidents
      .filter((e) => e.at > at - 900000)
      .map((e) => ({ ...e }));
    return {
      database: this.index.state,
      samples: this.successes.length,
      incidents,
      active: [...this.recent.values()].filter((c) => c.until > at).length,
    };
  }
}
const index = new CountryIndex();
export const loginProtection = new LoginProtection(index);
const countries = new CountryLibrary(index, () =>
  loginProtection.resetCountryProfile(),
);
export const countryProtection = Object.freeze({
  status: () => countries.status(),
  change: (action: "install" | "update" | "remove", revision: string) =>
    countries.change(action, revision),
});
channel("bonni.protection.status.v1").subscribe((context) => {
  if (context && typeof context === "object")
    Object.assign(context, { login: loginProtection.snapshot() });
});
