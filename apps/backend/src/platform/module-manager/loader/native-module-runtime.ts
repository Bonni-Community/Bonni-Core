import 'reflect-metadata';
import { HttpException, RequestMethod, UseGuards, UseInterceptors, type CallHandler, type DynamicModule,
  type ExecutionContext, type NestInterceptor, type Type } from '@nestjs/common';
import { GLOBAL_MODULE_METADATA, GUARDS_METADATA, INTERCEPTORS_METADATA, METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { RouteConfig } from '@nestjs/platform-fastify';
import { FASTIFY_ROUTE_CONFIG_METADATA } from '@nestjs/platform-fastify/constants.js';
import { finalize } from 'rxjs';
import { collectRoutes, Router as createRouter, type HttpSurface, type Request, type RequestHandler, type Router } from '@bonni/core-http';
import { NATIVE_MODULES_CONTRACT_VERSION, type NativeModulesPort } from '@bonni/core-contracts';

export type FirstPartyNativeModulePort = NativeModulesPort<Type<unknown> | DynamicModule, RequestHandler>;
type Endpoint = { method: string; path: string; target: object; name: string; descriptor: PropertyDescriptor };
type Entry = { active: boolean; disposed: boolean; admission: RequestHandler; definition: Type<unknown> | DynamicModule;
  endpoints: Endpoint[]; running: number; waiters: Array<() => void>; restoreMetadata: Array<() => void> };
type Registry = { claims: Map<string, Entry>; admitted: WeakMap<object, Entry> };
const registries = new WeakMap<HttpSurface, Registry>();
function fail(code: string): never { throw Object.assign(new Error(code), { code, statusCode: 503 }); }
const routeKey = (method: string, path: string) => method.toUpperCase() + ' ' + path.toLowerCase().replace(/:[a-z0-9_]+/g, ':param');
const inactive = () => new HttpException({ code: 'MODULE_NATIVE_INACTIVE' }, 503);

/** Inspect actual Nest metadata, rather than trusting a second route inventory. */
function endpoints(definition: Type<unknown> | DynamicModule, prefix: string): Endpoint[] {
  const found: Endpoint[] = [], visited = new Set<unknown>();
  function visit(value: Type<unknown> | DynamicModule) {
    if (visited.has(value)) return;
    visited.add(value);
    if (visited.size > 64) fail('MODULE_NATIVE_DEFINITION_INVALID');
    const dynamic = typeof value === 'object' && value !== null ? value : null;
    const module = dynamic?.module ?? value;
    if (typeof module !== 'function') fail('MODULE_NATIVE_DEFINITION_INVALID');
    if (dynamic?.global || Reflect.getMetadata(GLOBAL_MODULE_METADATA, module)) fail('MODULE_NATIVE_GLOBAL_SCOPE_FORBIDDEN');
    for (const provider of [...(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, module) || []), ...(dynamic?.providers || [])]) {
      if (provider && typeof provider === 'object' && typeof provider.provide === 'string'
        && /^APP_(?:GUARD|INTERCEPTOR|FILTER|PIPE)$/.test(provider.provide)) fail('MODULE_NATIVE_GLOBAL_SCOPE_FORBIDDEN');
    }
    const imports: unknown[] = [...(Reflect.getMetadata(MODULE_METADATA.IMPORTS, module) || []), ...(dynamic?.imports || [])];
    for (const imported of imports) {
      // Forward refs, promises and RouterModule indirection are deliberately
      // not a v1 registration surface. Their effective paths cannot be checked here.
      if (!imported || typeof imported !== 'function' && (typeof imported !== 'object' || !('module' in imported))) fail('MODULE_NATIVE_IMPORT_UNSUPPORTED');
      visit(imported as Type<unknown> | DynamicModule);
    }
    const controllers = new Set<Type<unknown>>([...(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, module) || []), ...(dynamic?.controllers || [])]);
    for (const controller of controllers) {
      const base = Reflect.getMetadata(PATH_METADATA, controller);
      if (typeof controller !== 'function' || typeof base !== 'string') fail('MODULE_NATIVE_CONTROLLER_INVALID');
      for (let target = controller.prototype; target && target !== Object.prototype; target = Object.getPrototypeOf(target)) {
        for (const name of Object.getOwnPropertyNames(target)) {
          const descriptor = Object.getOwnPropertyDescriptor(target, name)!;
          if (typeof descriptor.value !== 'function') continue;
          const method = Reflect.getMetadata(METHOD_METADATA, descriptor.value);
          if (method === undefined) continue;
          const leaf = Reflect.getMetadata(PATH_METADATA, descriptor.value);
          if (typeof leaf !== 'string' || !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(RequestMethod[method] || '')) fail('MODULE_NATIVE_ROUTE_INVALID');
          const path = '/' + [base, leaf].map(part => part.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
          if (!/^\/[A-Za-z0-9_/:.-]+$/.test(path) || path.includes('//') || path.split('/').some(part => part === '.' || part === '..')
            || !(path.toLowerCase() === prefix || path.toLowerCase().startsWith(prefix + '/'))) fail('MODULE_NATIVE_ROUTE_SCOPE_INVALID');
          found.push({ method: RequestMethod[method]!, path, target, name, descriptor });
          if (found.length > 256) fail('MODULE_NATIVE_DEFINITION_INVALID');
        }
      }
    }
  }
  visit(definition);
  if (!found.length) fail('MODULE_NATIVE_ROUTES_REQUIRED');
  return found;
}

function registryFor(surface: HttpSurface): Registry {
  let registry = registries.get(surface);
  if (registry) return registry;
  const ingress = surface.locals.nativeIngress as Router | undefined;
  if (!ingress || !Array.isArray(surface.locals.nativeModules)) fail('MODULE_NATIVE_HOST_UNAVAILABLE');
  registry = { claims: new Map(), admitted: new WeakMap() };
  const own = registry;
  // This extends only the existing bounded native admission chain. Business
  // handlers are owned by real Nest controllers and never enter a Router.
  ingress.use((request, response, next) => {
    const path = typeof request.route?.path === 'string' ? request.route.path : '';
    const entry = own.claims.get(routeKey(request.method, path))
      || (request.method === 'HEAD' ? own.claims.get(routeKey('GET', path)) : undefined);
    if (!entry) return next();
    if (!entry.active || entry.disposed) return response.status(503).json({ code: 'MODULE_NATIVE_INACTIVE' });
    try { return entry.admission(request, response, error => {
      if (error) return next(error);
      if (!entry.active || entry.disposed) return response.status(503).json({ code: 'MODULE_NATIVE_INACTIVE' });
      own.admitted.set(request, entry); next();
    }); } catch (error) { next(error); }
  });
  registries.set(surface, registry);return registry;
}

/** Only the authorized in-process loader calls this factory. The application
 * receives the frozen port, never the host surface or its activation methods. */
export function createStagedNativeModuleRuntime(surface: HttpSurface, moduleKey: string, legacyRouter: Router,
  hostAdmission: RequestHandler) {
  const key = /^(app|addon|plugin)\.([a-z0-9][a-z0-9-]*)$/.exec(moduleKey);
  if (!key || typeof hostAdmission !== 'function') fail('MODULE_NATIVE_SCOPE_INVALID');
  const prefix = '/api/' + key[1] + 's/' + key[2];
  const registry = registryFor(surface);
  let disposed = false, activated = false;
  const own: Entry[] = [];
  const port: FirstPartyNativeModulePort = Object.freeze({
    contractVersion: NATIVE_MODULES_CONTRACT_VERSION,
    register(input) {
      if (disposed || activated) fail('MODULE_NATIVE_REGISTRATION_CLOSED');
      if (surface.locals.nativeModulesSealed) fail('MODULE_NATIVE_RESTART_REQUIRED');
      if (!input || typeof input.admission !== 'function' || !input.module || own.length >= 8) fail('MODULE_NATIVE_DEFINITION_INVALID');
      const routes = endpoints(input.module, prefix), keys = new Set<string>();
      const legacy = new Set([...collectRoutes(surface), ...collectRoutes(legacyRouter)].map(route => routeKey(route.method, route.path)));
      for (const route of routes) {
        const key = routeKey(route.method, route.path);
        if (keys.has(key) || registry.claims.has(key) || legacy.has(key)) fail('MODULE_NATIVE_ROUTE_CONFLICT');
        keys.add(key);
      }
      const admission = createRouter({ mergeParams: true });
      admission.use(hostAdmission, input.admission);
      const entry: Entry = { active: false, disposed: false, admission, definition: input.module, endpoints: routes, running: 0, waiters: [], restoreMetadata: [] };
      const guard = { canActivate(context: ExecutionContext) {
        const request = context.switchToHttp().getRequest<{ raw: Request }>();
        if (!entry.active || entry.disposed || registry.admitted.get(request.raw) !== entry) throw inactive();
        return true;
      } };
      const interceptor: NestInterceptor = { intercept(context: ExecutionContext, next: CallHandler) {
        guard.canActivate(context);entry.running++;
        return next.handle().pipe(finalize(() => {
          entry.running--;
          if (!entry.running) entry.waiters.splice(0).forEach(resolve => resolve());
        }));
      } };
      for (const route of routes) {
        // A cancelled pre-start contribution may later retry the same imported
        // class. Restore exactly its prior metadata, including App decorators.
        for (const key of [FASTIFY_ROUTE_CONFIG_METADATA, GUARDS_METADATA, INTERCEPTORS_METADATA]) {
          const target = route.descriptor.value, hadOwn = Reflect.hasOwnMetadata(key, target), value = Reflect.getOwnMetadata(key, target);
          entry.restoreMetadata.push(() => { if (hadOwn) Reflect.defineMetadata(key, value, target);else Reflect.deleteMetadata(key, target); });
        }
        RouteConfig({ ...(Reflect.getMetadata(FASTIFY_ROUTE_CONFIG_METADATA, route.descriptor.value) || {}), bonniNative: true })(route.target, route.name, route.descriptor);
        UseGuards(guard)(route.target, route.name, route.descriptor);
        UseInterceptors(interceptor)(route.target, route.name, route.descriptor);
        registry.claims.set(routeKey(route.method, route.path), entry);
      }
      own.push(entry);surface.locals.nativeModules.push(input.module);
    },
  });
  return Object.freeze({ runtime: port,
    activate() { if (disposed) fail('MODULE_NATIVE_INACTIVE');activated = true;own.forEach(entry => { entry.active = true; }); },
    dispose() {
      // Revoke synchronously before waiting for admitted controller work.
      disposed = true;own.forEach(entry => { entry.active = false;entry.disposed = true; });
      if (!surface.locals.nativeModulesSealed) for (const entry of own) {
        const index = surface.locals.nativeModules.indexOf(entry.definition);if (index >= 0) surface.locals.nativeModules.splice(index, 1);
        for (const route of entry.endpoints) if (registry.claims.get(routeKey(route.method, route.path)) === entry) registry.claims.delete(routeKey(route.method, route.path));
        entry.restoreMetadata.splice(0).reverse().forEach(restore => restore());
      }
      return Promise.all(own.map(entry => entry.running ? new Promise<void>(resolve => { entry.waiters.push(resolve); }) : Promise.resolve())).then(() => undefined);
    },
  });
}
