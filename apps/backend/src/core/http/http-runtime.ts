import http from '@bonni/core-http';

export default http;

export const Router = http.Router;
export const json = http.json;
export const urlencoded = http.urlencoded;
export const raw = http.raw;
export const text = http.text;

// Do not export a binding named `static`.
// `static` is a reserved word in strict mode and can break the runtime transform.
export const httpStatic = http.static;
export const serveStatic = http.static;

export type {
  ErrorRequestHandler,
  NextFunction,
  Request,
  RequestHandler,
  Response,
  Router as RouteGroup,
} from '@bonni/core-http';
