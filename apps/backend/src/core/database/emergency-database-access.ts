import { isEmergencyAdministration } from '../../platform/auth/emergency-admin/emergency-auth-context.js';

const readOperations = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy']);
const rawReads = new Set(['$queryRaw', '$queryRawUnsafe']);
type ReadOperation = { owner: object; run(transaction: object): unknown };
const knownReads = new WeakMap<object, ReadOperation>();
const clients = new WeakMap<object, object>();

export function emergencyDatabaseDenied(): Error & { code: string; statusCode: 405 } {
  return Object.assign(new Error('EMERGENCY_BACKEND_READ_ONLY'), { code: 'EMERGENCY_BACKEND_READ_ONLY', statusCode: 405 as const });
}
export function assertEmergencyDatabaseWriteAllowed(): void {
  if (isEmergencyAdministration()) throw emergencyDatabaseDenied();
}
export function isEmergencyDatabaseReadOperation(operation: string): boolean { return readOperations.has(operation); }

function method(client: object, property: PropertyKey, args: unknown[]) {
  const selected: unknown = Reflect.get(client, property, client);
  if (typeof selected !== 'function') throw emergencyDatabaseDenied();
  return Reflect.apply(selected, client, args) as unknown;
}
function modelMethod(client: object, property: PropertyKey, operation: PropertyKey, args: unknown[]) {
  const delegate: unknown = Reflect.get(client, property, client);
  if (!delegate || typeof delegate !== 'object') throw emergencyDatabaseDenied();
  return method(delegate, operation, args);
}

/** One read statement. R/O PostgreSQL also rejects writes hidden in CTEs or
 * functions. Transaction control, multiple statements and GUC mutation cannot
 * escape the private R/O transaction through the generic query API. */
export function isEmergencyReadQuery(args: readonly unknown[]): boolean {
  const input = args[0];
  let sql: unknown;
  if (typeof input === 'string') sql = input;
  else if (Array.isArray(input) && input.every(part => typeof part === 'string')) sql = input.join(' ? ');
  else if (input && typeof input === 'object') {
    const strings: unknown = Reflect.get(input, 'strings');
    if (Array.isArray(strings) && strings.every(part => typeof part === 'string')) sql = strings.join(' ? ');
  }
  if (typeof sql !== 'string' || sql.length > 1024 * 1024) return false;
  let index = 0, ended = false, first = '';
  while (index < sql.length) {
    const char = sql.charAt(index), pair = sql.slice(index, index + 2);
    if (/\s/.test(char)) { index++; continue; }
    if (pair === '--') {
      const end = sql.slice(index + 2).search(/[\r\n]/);
      if (end < 0) break;
      index += 2 + end; continue;
    }
    if (pair === '/*') {
      let depth = 1; index += 2;
      while (index < sql.length && depth) {
        const next = sql.slice(index, index + 2);
        if (next === '/*') { depth++; index += 2; } else if (next === '*/') { depth--; index += 2; } else index++;
      }
      if (depth) return false;
      continue;
    }
    if (ended) return false;
    if (char === ';') { ended = true; index++; continue; }
    if (char === "'" || char === '"') {
      const escaped = char === "'" && /[Ee]/.test(sql.charAt(index - 1)) && !/[A-Za-z0-9_$]/.test(sql.charAt(index - 2));
      index++; let closed = false, literal = '';
      while (index < sql.length) {
        if (sql.charAt(index) === '\\' && char === "'") {
          if (!escaped) return false;
          literal += sql.slice(index, index + 2); index += 2; continue;
        }
        if (sql.charAt(index) === char) {
          if (sql.charAt(index + 1) === char) { literal += char; index += 2; continue; }
          index++; closed = true; break;
        }
        literal += sql.charAt(index); index++;
      }
      if (!closed) return false;
      if (char === '"' && literal.toLowerCase() === 'set_config') return false;
      continue;
    }
    if (char === '$') {
      const delimiter = /^(?:\$\$|\$[A-Za-z_][A-Za-z0-9_]*\$)/.exec(sql.slice(index))?.[0];
      if (delimiter) {
        const end = sql.indexOf(delimiter, index + delimiter.length);
        if (end < 0) return false;
        index = end + delimiter.length; continue;
      }
    }
    const token = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(index))?.[0];
    if (token) {
      if (!first) first = token.toUpperCase();
      if (token.toLowerCase() === 'set_config') return false;
      index += token.length;
    } else index++;
  }
  return new Set(['SELECT', 'WITH', 'SHOW', 'EXPLAIN', 'VALUES', 'TABLE']).has(first);
}

function guardedPromise(value: unknown, allowedRead: boolean, operation?: ReadOperation, restricted = false, restrictedRead?: () => unknown): unknown {
  if (!value || typeof value !== 'object' || Reflect.get(value, Symbol.toStringTag) !== 'PrismaPromise') return value;
  const check = () => { if ((restricted || isEmergencyAdministration()) && !allowedRead) throw emergencyDatabaseDenied(); };
  const proxy = new Proxy(value, { get(target, property) {
    const member: unknown = Reflect.get(target, property, target);
    if (typeof member !== 'function') return member;
    if (['then', 'catch', 'finally', 'requestTransaction'].includes(String(property))) return (...args: unknown[]) => {
      check();
      if ((restricted || isEmergencyAdministration()) && restrictedRead) {
        const redirected = restrictedRead();
        if (!redirected || typeof redirected !== 'object') throw emergencyDatabaseDenied();
        return method(redirected, property, args);
      }
      const result: unknown = Reflect.apply(member, target, args);
      return property === 'requestTransaction' ? guardedPromise(result, allowedRead, operation, restricted, restrictedRead) : result;
    };
    return member.bind(target);
  } });
  if (allowedRead && operation) { knownReads.set(value, operation); knownReads.set(proxy, operation); }
  return proxy;
}

async function readonlyTransaction(client: object, models: ReadonlySet<string>, owner: object, work: unknown, options?: unknown) {
  let reads: ReadOperation[] | undefined;
  if (Array.isArray(work)) {
    reads = work.map(value => {
      const entry = value && typeof value === 'object' ? knownReads.get(value) : undefined;
      if (!entry || entry.owner !== owner) throw emergencyDatabaseDenied();
      return entry;
    });
  } else if (typeof work !== 'function') throw emergencyDatabaseDenied();
  try {
    return await method(client, '$transaction', [async (transaction: object) => {
      await method(transaction, '$executeRawUnsafe', ['SET TRANSACTION READ ONLY']);
      // Take the initial snapshot before user query callbacks can alter TX mode.
      await method(transaction, '$queryRawUnsafe', ['SELECT 1']);
      const guarded = createClient(transaction, models, owner, true, true);
      if (reads) return Promise.all(reads.map(read => read.run(guarded)));
      if (typeof work !== 'function') throw emergencyDatabaseDenied();
      return work(guarded);
    }, options]);
  } catch (error) {
    const readonlyViolation = (value: unknown, depth = 0): boolean => {
      if (!value || typeof value !== 'object' || depth > 4) return false;
      if (['code', 'originalCode', 'sqlState'].some(key => Reflect.get(value, key) === '25006')) return true;
      return ['meta', 'cause', 'driverAdapterError'].some(key => readonlyViolation(Reflect.get(value, key), depth + 1));
    };
    if (readonlyViolation(error)) throw emergencyDatabaseDenied();
    throw error;
  }
}

function createClient<T extends object>(client: T, models: ReadonlySet<string>, owner: object, transaction = false, readonly = false): T {
  const delegates = new Map<PropertyKey, object>();
  const restricted = () => readonly || isEmergencyAdministration();
  return new Proxy(client, { get(_target, property) {
    if (property === 'then') return undefined;
    if (typeof property === 'string' && models.has(property)) {
      if (!delegates.has(property)) delegates.set(property, new Proxy({}, { get(_delegate, operation) {
        if (operation === 'then') return undefined;
        return (...args: unknown[]) => {
          const read = typeof operation === 'string' && readOperations.has(operation);
          if (restricted() && !read) throw emergencyDatabaseDenied();
          return guardedPromise(modelMethod(client, property, operation, args), read,
            read ? { owner, run: tx => modelMethod(tx, property, operation, args) } : undefined, readonly);
        };
      } }));
      return delegates.get(property);
    }
    if (property === '$transaction') return (work: unknown, options?: unknown) => {
      if (restricted()) {
        if (transaction) throw emergencyDatabaseDenied();
        return readonlyTransaction(client, models, owner, work, options);
      }
      if (typeof work === 'function') return method(client, property, [
        (tx: object) => work(createClient(tx, models, owner, true)), options,
      ]);
      return method(client, property, [work, options]);
    };
    if (typeof property === 'string' && rawReads.has(property)) return (...args: unknown[]) => {
      const read = isEmergencyReadQuery(args);
      if (restricted()) {
        if (!read) throw emergencyDatabaseDenied();
        if (!readonly) {
          if (transaction) throw emergencyDatabaseDenied();
          return readonlyTransaction(client, models, owner, (tx: object) => method(tx, property, args));
        }
      }
      return guardedPromise(method(client, property, args), read,
        read ? { owner, run: tx => method(tx, property, args) } : undefined, readonly,
        !readonly && read ? () => {
          if (transaction) throw emergencyDatabaseDenied();
          return readonlyTransaction(client, models, owner, (tx: object) => method(tx, property, args));
        } : undefined);
    };
    const value: unknown = Reflect.get(client, property, client);
    if (typeof value === 'function') return (...args: unknown[]) => {
      if (property === '$disconnect') return Reflect.apply(value, client, args) as unknown;
      if (restricted()) throw emergencyDatabaseDenied();
      const result = Reflect.apply(value, client, args) as unknown;
      if (property === '$extends' && result && typeof result === 'object') return guardEmergencyDatabaseClient(result, models);
      return guardedPromise(result, false);
    };
    if (restricted()) throw emergencyDatabaseDenied();
    return value;
  } });
}

/** This guards Core's owned facades. It is not a sandbox for arbitrary JS. */
export function guardEmergencyDatabaseClient<T extends object>(client: T, models: ReadonlySet<string>): T {
  const existing = clients.get(client);
  if (existing) return existing as T;
  const guarded = createClient(client, models, client);
  clients.set(client, guarded);
  return guarded;
}
