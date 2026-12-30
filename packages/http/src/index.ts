import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { All, Controller, HttpCode, Module, Req, Res, RequestMapping, RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import helmet from '@fastify/helmet';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { match } from 'path-to-regexp';
import { createReadStream } from 'node:fs';
import type { Stats } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';

export type NextFunction = (error?: unknown) => void;
const parsedBody = Symbol('parsedBody');
const transportRequestId = Symbol('transportRequestId');
export const getTransportRequestId = (request: Request): string | undefined => (request as any)[transportRequestId];
export type CookieOptions = { path?: string; httpOnly?: boolean; secure?: boolean; sameSite?: string; maxAge?: number };
export interface Request<P = Record<string, string>, _R = unknown, B = any, Q = Record<string, any>> extends IncomingMessage {
  originalUrl: string; baseUrl: string; path: string; method: string;
  body: B; params: P; query: Q; protocol: string; secure: boolean; ip: string;
  app: Router; res: Response; auth?: any; user?: any; route?: { path: string | RegExp };
  [parsedBody]?: boolean;
  get(name: string): string | undefined; header(name: string): string | undefined;
  is(type: string): string | false;
}
export interface Response extends ServerResponse {
  locals: Record<string, any>;
  status(code: number): this; json(value: unknown): this; send(value?: unknown): this;
  sendStatus(code: number): this; type(value: string): this;
  set(name: string | Record<string, string>, value?: string): this;
  vary(value: string): this; redirect(location: string): this; redirect(code: number, location: string): this;
  sendFile(file: string, callback?: (error?: Error) => void): this;
  cookie(name: string, value: string, options?: CookieOptions): this;
}
export type RequestHandler = (req: Request, res: Response, next: NextFunction) => unknown;
export type ErrorRequestHandler = (error: unknown, req: Request, res: Response, next: NextFunction) => unknown;
type Handler = RequestHandler | ErrorRequestHandler;
type Pattern = string | RegExp;
type Layer = { path: Pattern; method: string | null; handlers: Handler[] };
export interface Router extends RequestHandler {
  layers: Layer[]; locals: Record<string, any>; settings: Record<string, any>;
  use(...handlers: RequestHandler[]): this;
  use(path: Pattern | Pattern[], ...handlers: RequestHandler[]): this;
  use(handler: ErrorRequestHandler): this;
  get(path: Pattern | Pattern[], ...handlers: RequestHandler[]): this;
  post(path: Pattern | Pattern[], ...handlers: RequestHandler[]): this;
  put(path: Pattern | Pattern[], ...handlers: RequestHandler[]): this;
  patch(path: Pattern | Pattern[], ...handlers: RequestHandler[]): this;
  delete(path: Pattern | Pattern[], ...handlers: RequestHandler[]): this;
  options(path: Pattern | Pattern[], ...handlers: RequestHandler[]): this;
  head(path: Pattern | Pattern[], ...handlers: RequestHandler[]): this;
  all(path: Pattern | Pattern[], ...handlers: RequestHandler[]): this;
  set(name: string, value: unknown): this;
  route(path: Pattern): RouteChain;
  listen(port: number, host?: string | (() => void), callback?: () => void): Server;
  createNestApplication(): Promise<NestFastifyApplication>;
}
type RouteChain = { [K in 'get' | 'post' | 'put' | 'patch' | 'delete' | 'head' | 'options' | 'all']: (...handlers: RequestHandler[]) => RouteChain };
export type HttpSurface = Router;

export function collectRoutes(group: Router, prefix = '', ancestors = new Set<Router>()): Array<{ method: string; path: string }> {
  if (ancestors.has(group)) throw new Error('HTTP_ROUTE_GROUP_CYCLE');
  const seen = new Set(ancestors); seen.add(group);
  const routes: Array<{ method: string; path: string }> = [];
  for (const layer of group.layers) {
    if (typeof layer.path !== 'string') continue;
    const full = (prefix.replace(/\/$/, '') + '/' + layer.path.replace(/^\//, '')).replace(/\/$/, '') || '/';
    if (layer.method) routes.push({ method: layer.method, path: full });
    else for (const handler of layer.handlers) if (Array.isArray((handler as Router).layers)) routes.push(...collectRoutes(handler as Router, full, seen));
  }
  return routes;
}

function parsedPath(url: string) { return url.split('?')[0] || '/'; }
function matcher(pattern: Pattern, end: boolean) {
  if (pattern === '/' && !end) return (_path: string) => ({ path: '/', params: {} });
  if (pattern instanceof RegExp) return (path: string) => {
    pattern.lastIndex = 0;
    const result = pattern.exec(path);
    return result?.index === 0 ? { path: result[0], params: Object.fromEntries(result.slice(1).map((value, i) => [String(i), value])) } : false;
  };
  return match(pattern, { end, trailing: true, sensitive: false, decode: decodeURIComponent });
}

/** Ordered portable handler groups. Nest and Fastify own the listener and request lifecycle. */
export function Router(options: { mergeParams?: boolean } = {}): Router {
  const group = ((req: Request, res: Response, done: NextFunction) => {
    const inheritedParams = req.params;
    if (!options.mergeParams) req.params = {};
    const finish: NextFunction = error => { req.params = inheritedParams; done(error); };
    let index = 0;
    const dispatch: NextFunction = (error) => {
      if (res.writableEnded || res.destroyed) return;
      const layer = group.layers[index++];
      if (!layer) { finish(error); return; }
      const method = req.method.toUpperCase();
      if (layer.method && layer.method !== '*' && layer.method !== method && !(method === 'HEAD' && layer.method === 'GET')) { dispatch(error); return; }
      let found;
      try { found = matcher(layer.path, !!layer.method)(parsedPath(req.url || '/')); }
      catch (cause) { dispatch(Object.assign(new Error('Invalid request path'), { status: 400 })); return; }
      if (!found) { dispatch(error); return; }
      const saved = { url: req.url, path: req.path, params: req.params, baseUrl: req.baseUrl };
      req.params = { ...saved.params, ...found.params } as Request['params'];
      if (!layer.method && found.path !== '/') {
        req.url = (req.url || '/').slice(found.path.replace(/\/$/, '').length) || '/';
        if (req.url.startsWith('?')) req.url = '/' + req.url;
        req.path = parsedPath(req.url);
        req.baseUrl += found.path.replace(/\/$/, '');
      }
      if (layer.method) req.route = { path: layer.path };
      let handlerIndex = 0;
      const restore = () => Object.assign(req, saved);
      const next: NextFunction = (cause) => {
        if (cause === 'router') { restore(); finish(); return; }
        if (cause === 'route') { restore(); dispatch(); return; }
        if (res.writableEnded || res.destroyed) return;
        const handler = layer.handlers[handlerIndex++];
        if (!handler) { restore(); dispatch(cause); return; }
        if (!!cause !== (handler.length === 4)) { next(cause); return; }
        let called = false;
        const advance: NextFunction = (failure) => { if (!called) { called = true; next(failure); } };
        try {
          const result = cause ? (handler as ErrorRequestHandler)(cause, req, res, advance) : (handler as RequestHandler)(req, res, advance);
          if (result && typeof (result as Promise<unknown>).then === 'function') void Promise.resolve(result).catch(advance);
        } catch (failure) { advance(failure); }
      };
      next(error);
    };
    dispatch();
  }) as Router;
  group.layers = []; group.locals = Object.create(null); group.settings = Object.create(null);
  const add = (method: string | null, path: Pattern | Pattern[], handlers: Handler[]) => {
    for (const entry of Array.isArray(path) ? path : [path]) group.layers.push({ method, path: entry, handlers: handlers.flat() });
    return group;
  };
  group.use = ((...args: unknown[]) => {
    const first = args[0]; const hasPath = typeof first === 'string' || first instanceof RegExp || Array.isArray(first);
    const path = hasPath ? args.shift() as Pattern | Pattern[] : '/';
    const handlers = args.flat();
    if (!handlers.every(value => typeof value === 'function')) throw new Error('HTTP_HANDLER_INVALID');
    return add(null, path, handlers as Handler[]);
  }) as Router['use'];
  for (const method of ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'all'] as const) {
    group[method] = ((path: Pattern | Pattern[], ...handlers: RequestHandler[]) => add(method === 'all' ? '*' : method.toUpperCase(), path, handlers)) as Router[typeof method];
  }
  group.set = (name, value) => { group.settings[name] = value; return group; };
  group.route = path => {
    const chain = {} as RouteChain;
    for (const method of ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'all'] as const) {
      chain[method] = (...handlers) => { group[method](path, ...handlers); return chain; };
    }
    return chain;
  };
  group.createNestApplication = () => createNestApplication(group);
  group.listen = (port, hostOrCallback, callback) => {
    const adapter = new FastifyAdapter({ routerOptions: { caseSensitive: false, ignoreTrailingSlash: true }, bodyLimit: 50 * 1024 * 1024, trustProxy: group.settings['trust proxy'] || false,
      requestTimeout: 120000, connectionTimeout: 15000, keepAliveTimeout: 5000 });
    const server = adapter.getInstance().server;
    const host = typeof hostOrCallback === 'string' ? hostOrCallback : '127.0.0.1';
    const onStarted = typeof hostOrCallback === 'function' ? hostOrCallback : callback;
    void createNestApplication(group, adapter).then(async app => {
      await app.listen(port, host);
      const close = server.close.bind(server);
      server.close = ((done?: (error?: Error) => void) => {
        void app.close().then(() => done?.(), error => done?.(error));
        server.close = close;
        return server;
      }) as typeof server.close;
      onStarted?.();
    }).catch(error => server.emit('error', error));
    return server;
  };
  return group;
}

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8' };
const mime = (value: string) => value.includes('/') ? value : MIME[value.startsWith('.') ? value : '.' + value] || 'application/octet-stream';

function responseFacade(reply: FastifyReply): Response {
  const raw = reply.raw;
  const locals: Record<string, unknown> = Object.create(null);
  const facade: Record<string, unknown> = {
    locals,
    status(code: number) { reply.code(code); return proxy; },
    json(value: unknown) { reply.type('application/json; charset=utf-8').send(value); return proxy; },
    send(value?: unknown) { reply.send(value); return proxy; },
    sendStatus(code: number) { reply.code(code).send(STATUS_CODES[code] || ''); return proxy; },
    end(value?: unknown) { reply.send(value === undefined ? '' : value); return proxy; },
    type(value: string) { reply.type(mime(value)); return proxy; },
    setHeader(name: string, value: string | number | string[]) { reply.header(name, value); return proxy; },
    getHeader(name: string) { return reply.getHeader(name); },
    removeHeader(name: string) { reply.removeHeader(name); },
    set(name: string | Record<string, string>, value?: string) {
      if (typeof name === 'object') { for (const [key, val] of Object.entries(name)) reply.header(key, val); }
      else reply.header(name, value!);
      return proxy;
    },
    vary(value: string) { const before = String(reply.getHeader('vary') || ''); const values = new Set(before.split(',').map(s => s.trim()).filter(Boolean)); values.add(value); reply.header('Vary', [...values].join(', ')); return proxy; },
    redirect(code: number | string, location?: string) { reply.code(typeof code === 'number' ? code : 302).header('Location', typeof code === 'string' ? code : location!).send(); return proxy; },
    sendFile(file: string, callback?: (error?: Error) => void) {
      void stat(file).then(info => {
        if (!isAbsolute(file) || !info.isFile()) throw new Error('HTTP_FILE_INVALID');
        if (!reply.hasHeader('Content-Type')) reply.type(MIME[extname(file)] || 'application/octet-stream');
        reply.header('Content-Length', info.size);
        const stream = createReadStream(file);
        stream.once('error', error => callback ? callback(error) : reply.send(error));
        reply.send(stream); callback?.();
      }).catch(error => callback ? callback(error) : reply.code(404).send({ error: 'FILE_NOT_FOUND' }));
      return proxy;
    },
    cookie(name: string, value: string, options: CookieOptions = {}) {
      if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) throw new Error('COOKIE_NAME_INVALID');
      let cookie = name + '=' + encodeURIComponent(value);
      cookie += '; Path=' + (options.path || '/');
      if (options.httpOnly) cookie += '; HttpOnly';
      if (options.secure) cookie += '; Secure';
      if (options.sameSite) cookie += '; SameSite=' + String(options.sameSite).replace(/^./, c => c.toUpperCase());
      if (options.maxAge !== undefined) cookie += '; Max-Age=' + Math.floor(Number(options.maxAge) / 1000);
      const current = reply.getHeader('set-cookie');
      reply.removeHeader('set-cookie');
      reply.header('set-cookie', [...(Array.isArray(current) ? current.map(String) : current ? [String(current)] : []), cookie]);
      return proxy;
    },
  };
  const proxy = new Proxy(raw, {
    get(target, key) {
      if (key === 'statusCode') return reply.statusCode;
      if (key === 'headersSent' || key === 'writableEnded') return raw.headersSent || reply.sent;
      if (typeof key === 'string' && key in facade) return facade[key];
      const value: unknown = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, key, value) { if (key === 'statusCode') { reply.code(value); return true; } return Reflect.set(target, key, value, target); },
  }) as Response;
  return proxy;
}

function requestFacade(request: FastifyRequest, reply: Response, surface: Router): Request {
  const req = request.raw as Request;
  req.originalUrl = request.url; req.baseUrl = ''; req.path = parsedPath(request.url);
  req.params = {}; req.body = undefined; req.query = request.query as Request['query'];
  req.protocol = request.protocol; req.secure = request.protocol === 'https'; req.ip = request.ip;
  req.app = surface; req.res = reply;
  (req as any)[transportRequestId] = request.id;
  req.get = req.header = name => { const val = request.headers[name.toLowerCase()]; return Array.isArray(val) ? val.join(', ') : val === undefined ? undefined : String(val); };
  req.is = type => { const content = String(req.get('content-type') || '').split(';')[0]!; return content === type || (type.endsWith('/*') && content.startsWith(type.slice(0, -1))) ? content : false; };
  return req;
}

export async function createNestApplication(surface: Router, providedAdapter?: FastifyAdapter): Promise<NestFastifyApplication> {
  // Native feature contributions are a startup-only capability. Nest/Fastify
  // cannot safely add or replace controller routes after initialisation.
  surface.locals.nativeModulesSealed = true;
  const adapter = providedAdapter || new FastifyAdapter({ routerOptions: { caseSensitive: false, ignoreTrailingSlash: true }, bodyLimit: 50 * 1024 * 1024, trustProxy: surface.settings['trust proxy'] || false });
  const fastify = adapter.getInstance();
  fastify.server.headersTimeout = 15_000;
  fastify.server.requestTimeout = 120_000;
  fastify.server.keepAliveTimeout = 5_000;
  fastify.server.maxHeadersCount = 100;
  fastify.server.maxRequestsPerSocket = 1000;
  fastify.removeAllContentTypeParsers();
  // The bounded parser stages below read the native payload stream only after
  // origin/IP guards. Credentials never cross a permissive global body parser.
  fastify.addContentTypeParser('*', (_request, payload, done) => done(null, payload));
  fastify.addHook('onRequest', (request, reply, done) => {
    request.id = randomUUID();
    reply.header('Request-Id', request.id);
    reply.header('X-Request-Id', request.id);
    done();
  });
  fastify.addHook('preHandler', (request, reply, done) => {
    if (!(request.routeOptions.config as any)?.bonniNative) { done(); return; }
    const ingress = surface.locals.nativeIngress as Router | undefined;
    if (!ingress) { reply.code(503).send({ error: 'NATIVE_INGRESS_UNAVAILABLE' }); return; }
    const response = responseFacade(reply);
    const req = requestFacade(request, response, surface);
    req.route = { path: request.routeOptions.url || '[native]' };
    req.params = request.params as Request['params'];
    ingress(req, response, error => {
      if (error) {
        const handler = surface.locals.nativeErrorHandler as ErrorRequestHandler | undefined;
        if (handler) handler(error, req, response, () => { if (!reply.sent) reply.code(500).send({ error: 'INTERNAL_SERVER_ERROR' }); });
        else reply.code(500).send({ error: 'INTERNAL_SERVER_ERROR' });
        return;
      }
      if (!reply.sent) {
        // Native Nest controllers receive only the body admitted by the same
        // bounded ingress as the existing routes, never the unparsed stream.
        request.body = req.body;
        // Carry only the host/admission facade fields, never similarly named
        // JSON properties. Native controllers keep the same verified actor.
        for (const field of ['user', 'account', 'auth', 'bonniIdentityVerified'] as const) {
          (request as unknown as Record<string, unknown>)[field] = (req as unknown as Record<string, unknown>)[field];
        }
        done();
      }
    });
  });

  class SurfaceController {
    dispatch(request: FastifyRequest, reply: FastifyReply) {
      const response = responseFacade(reply);
      const req = requestFacade(request, response, surface);
      return new Promise<void>(resolveRequest => {
        reply.raw.once('finish', () => resolveRequest());
        reply.raw.once('close', () => resolveRequest());
        surface(req, response, error => {
          if (!reply.sent) {
            if (error) {
              const details = typeof error === 'object' && error !== null ? error as { statusCode?: unknown; status?: unknown } : {};
              const requested = details.statusCode || details.status;
              const status = typeof requested === 'number' && Number.isInteger(requested) ? requested : 500;
              reply.code(status >= 400 && status < 600 ? status : 500).send({ error: status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'REQUEST_ERROR' });
            } else reply.code(404).send({ error: 'NOT_FOUND' });
          }
          req.resume();
        });
      });
    }
  }
  Controller()(SurfaceController);
  const descriptor = Object.getOwnPropertyDescriptor(SurfaceController.prototype, 'dispatch')!;
  All('*')(SurfaceController.prototype, 'dispatch', descriptor);
  Req()(SurfaceController.prototype, 'dispatch', 0); Res()(SurfaceController.prototype, 'dispatch', 1);
  class SurfaceModule {}
  const controllers: Array<new () => object> = [];
  const domainModules: Array<new () => object> = [];
  const routeKeys = new Set<string>();
  const nativeRoutes = collectRoutes(surface).filter(route => /^\/[a-zA-Z0-9_/:.\-]*$/.test(route.path));
  const byDomain = new Map<string, Array<{ method: string; path: string }>>();
  for (const route of nativeRoutes) {
    const key = route.method + ' ' + route.path;
    if (routeKeys.has(key)) continue;
    routeKeys.add(key);
    const domain = route.path.split('/').slice(0, 3).join('/');
    const entries = byDomain.get(domain) || []; entries.push(route); byDomain.set(domain, entries);
  }
  for (const [domain, routes] of byDomain) {
    class DomainController {}
    Object.defineProperty(DomainController, 'name', { value: domain.replace(/\W/g, '_') + 'Controller' });
    Controller()(DomainController);
    for (const [index, route] of routes.entries()) {
      const key = 'route' + index;
      Object.defineProperty(DomainController.prototype, key, { value: function(request: FastifyRequest, reply: FastifyReply) { return SurfaceController.prototype.dispatch(request, reply); }, configurable: true });
      const descriptor = Object.getOwnPropertyDescriptor(DomainController.prototype, key)!;
      RequestMapping({ path: route.path, method: route.method === '*' ? RequestMethod.ALL : RequestMethod[route.method as keyof typeof RequestMethod] })(DomainController.prototype, key, descriptor);
      HttpCode(200)(DomainController.prototype, key, descriptor);
      Req()(DomainController.prototype, key, 0); Res()(DomainController.prototype, key, 1);
    }
    class DomainModule {}
    Object.defineProperty(DomainModule, 'name', { value: domain.replace(/\W/g, '_') + 'Module' });
    Module({ controllers: [DomainController], providers: [{ provide: 'CORE_DOMAIN_ROUTER', useValue: surface }] })(DomainModule);
    domainModules.push(DomainModule);
  }
  // Regex frontends and modules installed after startup use the final native
  // Nest route. Known API endpoints have explicit native method/path metadata.
  controllers.push(SurfaceController);
  surface.locals.nativeRouteCount = routeKeys.size;
  surface.locals.nativeControllerCount = byDomain.size;
  surface.locals.nativeModuleCount = domainModules.length + 1;
  Module({ imports: [...domainModules, ...(surface.locals.nativeModules || [])], controllers, providers: [{ provide: 'CORE_HTTP_SURFACE', useValue: surface }] })(SurfaceModule);
  const app = await NestFactory.create<NestFastifyApplication>(SurfaceModule, adapter, { logger: false, bodyParser: false, abortOnError: false });
  await app.register(helmet, surface.settings.helmet || {});
  await app.init();
  return app;
}

function bytes(value: number | string = '100kb') {
  if (typeof value === 'number') return value;
  const matched = /^(\d+)(b|kb|mb)?$/i.exec(value);
  if (!matched) throw new Error('BODY_LIMIT_INVALID');
  return Number(matched[1]) * ({ b: 1, kb: 1024, mb: 1024 * 1024 }[matched[2]?.toLowerCase() || 'b']!);
}
type ParseOptions = { limit?: number | string; type?: string | string[] | ((request: Request) => boolean); inflate?: boolean; extended?: boolean };
function parser(kind: 'json' | 'raw' | 'text' | 'urlencoded', options: ParseOptions = {}): RequestHandler {
  const maximum = bytes(options.limit);
  return (req, _res, next) => {
    if (req[parsedBody]) { next(); return; }
    const type = String(req.get('content-type') || '').split(';')[0]!.toLowerCase();
    const wants = typeof options.type === 'function' ? options.type(req) :
      options.type ? (Array.isArray(options.type) ? options.type : [options.type]).some(value => value === '*/*' || value === type || (value.endsWith('/*') && type.startsWith(value.slice(0, -1)))) :
      kind === 'json' ? type === 'application/json' || type.endsWith('+json') : kind === 'urlencoded' ? type === 'application/x-www-form-urlencoded' : kind === 'text' ? type.startsWith('text/') : type === 'application/octet-stream';
    if (!wants) { next(); return; }
    const fail = (status: number, errorType: string) => Object.assign(new Error(errorType), { status, type: errorType });
    const encoding = req.get('content-encoding');
    if (encoding && encoding !== 'identity') { next(fail(415, 'encoding.unsupported')); req.resume(); return; }
    const declared = req.get('content-length');
    if (declared && Number(declared) > maximum) { next(fail(413, 'entity.too.large')); req.resume(); return; }
    void (async () => {
      const body = await new Promise<Buffer>((resolveBody, rejectBody) => {
        const chunks: Buffer[] = []; let size = 0; let completed = false;
        const finish = (error?: Error) => {
          if (completed) return; completed = true;
          req.off('data', data); req.off('end', end); req.off('error', failed); req.off('aborted', aborted);
          if (error) { chunks.length = 0; rejectBody(error); req.resume(); }
          else resolveBody(Buffer.concat(chunks));
        };
        const data = (chunk: Buffer | string) => {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buffer.length;
          if (size > maximum) finish(fail(413, 'entity.too.large'));
          else chunks.push(buffer);
        };
        const end = () => finish();
        const failed = (error: Error) => finish(error);
        const aborted = () => finish(fail(400, 'request.aborted'));
        req.on('data', data); req.once('end', end); req.once('error', failed); req.once('aborted', aborted);
      });
      try {
        if (kind === 'raw') req.body = body;
        else if (kind === 'text') req.body = body.toString('utf8');
        else if (kind === 'urlencoded') req.body = Object.fromEntries(new URLSearchParams(body.toString('utf8')));
        else { req.body = body.length ? JSON.parse(body.toString('utf8'), (key, value) => { if (key === '__proto__') throw new Error('JSON_PROTOTYPE_FORBIDDEN'); return value; }) : {}; if (!req.body || typeof req.body !== 'object') throw new Error('JSON_OBJECT_REQUIRED'); }
      } catch { throw fail(400, 'entity.parse.failed'); }
      req[parsedBody] = true; next();
    })().catch(next);
  };
}
export const json = (options?: ParseOptions) => parser('json', options);
export const raw = (options?: ParseOptions) => parser('raw', options);
export const text = (options?: ParseOptions) => parser('text', options);
export const urlencoded = (options?: ParseOptions) => parser('urlencoded', options);

type StaticOptions = { index?: string | false; etag?: boolean; lastModified?: boolean; cacheControl?: boolean; setHeaders?: (response: Response, file: string, stats: Stats) => void };
export function serveStatic(directory: string, options: StaticOptions = {}): RequestHandler {
  const root = resolve(directory);
  return (req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) { next(); return; }
    void (async () => {
      let requested: string;
      try { requested = decodeURIComponent(req.path); } catch { res.status(400).end(); return; }
      const parts = requested.split('/');
      if (parts.some(segment => segment === '..' || segment.includes('\\') || segment.includes('\0') || segment.startsWith('.'))) { next(); return; }
      let file = resolve(root, '.' + requested);
      const info = await stat(file).catch(() => null);
      if (info?.isDirectory() && options.index !== false) file = resolve(file, options.index || 'index.html');
      const [realRoot, realFile] = await Promise.all([realpath(root), realpath(file)]).catch(() => ['', '']);
      if (!realRoot || !realFile || relative(realRoot, realFile).split(sep).includes('..') || isAbsolute(relative(realRoot, realFile))) { next(); return; }
      const fileInfo = await stat(realFile);
      if (!fileInfo.isFile()) { next(); return; }
      options.setHeaders?.(res, realFile, fileInfo);
      res.sendFile(realFile, error => { if (error) next(error); });
    })().catch(next);
  };
}

function http(): Router { return Router(); }
http.Router = Router; http.json = json; http.raw = raw; http.text = text; http.urlencoded = urlencoded; http.static = serveStatic;
declare namespace http { export type Request = import('./index.js').Request; export type Response = import('./index.js').Response; export type NextFunction = import('./index.js').NextFunction; }
export default http;
