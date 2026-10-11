import { randomUUID } from 'node:crypto';

import { NextFunction, Request, Response } from 'express';

import { diagnosticContext } from './diagnostic-context';
import { pseudonym } from './diagnostic-sanitizer';
import { diagnostics } from './diagnostics.service';

const PREFIXES = new Set([
  'call',
  'instance',
  'message',
  'chat',
  'group',
  'business',
  'localTemplate',
  'template',
  'settings',
  'proxy',
  'label',
  'webhook',
  'graph',
  'compat',
  'integrations',
  'storage',
]);

type MissingBucket = {
  instanceId: string;
  method: string;
  route: string;
  suppressed: number;
  timer: ReturnType<typeof setTimeout>;
};

/** Only the authenticated, explicitly tagged missing-instance case is expected. */
export function isExpectedInstanceNotFound(error: unknown, res: Pick<Response, 'locals'>): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      (error as { status?: unknown }).status === 404 &&
      res.locals?.instanceNotFound === true,
  );
}

export function createDiagnosticObserver(
  sink: Pick<typeof diagnostics, 'record'> = diagnostics,
  options: { missingWindowMs?: number } = {},
) {
  const grouped = new Map<string, MissingBucket>();
  const missingWindowMs =
    Number.isFinite(options.missingWindowMs) &&
    Number(options.missingWindowMs) >= 10 &&
    Number(options.missingWindowMs) <= 60000
      ? Number(options.missingWindowMs)
      : 60000;

  return (req: Request, res: Response, next: NextFunction) => {
    const traceId = randomUUID();
    const started = performance.now();
    const prefix = req.path.split('/')[1];
    // Polling the diagnostics screen must not fill its own history. No URL is retained.
    const skip = ['diagnostics', 'operations', 'health', 'metrics', 'manager', 'store'].includes(prefix);
    let finished = false;
    res.setHeader('X-Request-Id', traceId);
    const complete = (aborted: boolean) => {
      if (finished) return;
      finished = true;
      if (skip && res.statusCode < 400 && !aborted) return;
      const template = typeof req.route?.path === 'string' ? req.route.path : '/unknown';
      const route = `${PREFIXES.has(prefix) ? `/${prefix}` : ''}${template}`;
      const durationMs = performance.now() - started;
      const instanceNotFound = res.statusCode === 404 && res.locals?.instanceNotFound === true;
      if (instanceNotFound) {
        // The original name is only held in res.locals during the HTTP request.
        // Persist and group using the same stable pseudonym as other diagnostics.
        const rawName = res.locals.instanceDiagnosticName;
        const instanceId = typeof rawName === 'string' && rawName ? `instance-${pseudonym(rawName)}` : undefined;
        const key = `${req.method}:${route}:${instanceId || 'none'}`;
        const previous = grouped.get(key);
        if (previous) {
          previous.suppressed++;
          return;
        }
        sink.record({
          code: 'instance.not_found',
          traceId,
          instanceId,
          method: req.method,
          route,
          status: 404,
          durationMs,
          attempts: 1,
          grouped: false,
        });
        // Bounded memory and one inexpensive unref'd summary per active key:
        // frequent polling produces a summary instead of one event per request.
        if (grouped.size >= 256) return;
        const entry: MissingBucket = {
          instanceId: instanceId || '',
          method: req.method,
          route,
          suppressed: 0,
          timer: undefined as unknown as ReturnType<typeof setTimeout>,
        };
        entry.timer = setTimeout(() => {
          if (grouped.get(key) !== entry) return;
          grouped.delete(key);
          if (entry.suppressed > 0) {
            sink.record({
              code: 'instance.not_found',
              instanceId: entry.instanceId || undefined,
              method: entry.method,
              route: entry.route,
              status: 404,
              attempts: entry.suppressed,
              grouped: true,
            });
          }
        }, missingWindowMs);
        entry.timer.unref?.();
        grouped.set(key, entry);
        return;
      }
      sink.record({
        code: 'http.request',
        traceId,
        method: req.method,
        route,
        status: res.statusCode,
        durationMs,
        aborted,
      });
    };
    res.once('finish', () => complete(false));
    res.once('close', () => complete(!res.writableFinished));
    diagnosticContext.run({ traceId }, next);
  };
}

export const observeDiagnostics = createDiagnosticObserver();
