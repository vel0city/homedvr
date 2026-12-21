/**
 * Express 4 does not catch rejected promises from async route handlers: the
 * request hangs and the rejection is unhandled, which crashes Node. This returns
 * a Router whose handlers have their rejections forwarded to next(err), so they
 * reach the JSON error handler in index.js. (Express 5 does this natively.)
 */
import { Router } from 'express';

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'all', 'use'];

function wrap(fn) {
  // Leave error handlers (arity 4) and non-functions (paths, sub-routers) alone
  if (typeof fn !== 'function' || fn.length === 4) return fn;
  return function asyncSafe(req, res, next) {
    try {
      const result = fn(req, res, next);
      if (result && typeof result.catch === 'function') result.catch(next);
      return result;
    } catch (e) {
      return next(e);
    }
  };
}

export function asyncRouter(options) {
  const router = Router(options);
  for (const m of METHODS) {
    const orig = router[m].bind(router);
    router[m] = (...args) => orig(...args.map(wrap));
  }
  return router;
}
