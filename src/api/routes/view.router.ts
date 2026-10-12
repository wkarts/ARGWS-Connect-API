import { RouterBroker } from '@api/abstract/abstract.router';
import { ManagerEmbeddingService } from '@api/services/manager-embedding.service';
import { ManagerOptionalServicesService } from '@api/services/manager-optional-services.service';
import { traccarManagerPortalEnabled } from '@api/services/traccar-manager.service';
import { managerFeatures } from '@config/manager-features.config';
import { internalDocsTarget } from '@utils/internalDocsTarget';
import { type ManagerFramePolicy, managerFramePolicy } from '@utils/managerFramePolicy';
import express, { Router } from 'express';
import fs from 'fs';
import path from 'path';

function envBoolean(name: string, fallback: boolean): boolean {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function readApplicationVersion(): string {
  try {
    const packageJson = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
      version?: unknown;
    };
    const version = String(packageJson.version || '').trim();
    return version || 'develop';
  } catch {
    return 'develop';
  }
}

const applicationVersion = readApplicationVersion();

function managerRuntimeConfig(
  embedding: ManagerFramePolicy = managerFramePolicy(),
  featureOverrides: Record<string, boolean> = {},
) {
  const base = {
    compatibility: 'current',
    apiBaseUrl: process.env.MANAGER_API_BASE_URL?.trim() || '',
    serviceBasePath: '/manager-api/v1',
    requestTimeoutMs: Number.parseInt(process.env.MANAGER_REQUEST_TIMEOUT_MS || '30000', 10) || 30000,
    authMode: process.env.MANAGER_AUTH_MODE === 'account' ? 'account' : 'access-code',
    appVersion: applicationVersion,
    embedding,
    features: { ...managerFeatures(), traccar: traccarManagerPortalEnabled() },
  };
  return { ...base, features: { ...base.features, ...featureOverrides } };
}

export class ViewsRouter extends RouterBroker {
  public readonly router: Router;

  constructor(
    private readonly embeddingService: ManagerEmbeddingService,
    private readonly optionalServices: ManagerOptionalServicesService,
  ) {
    super();
    this.router = Router();

    const basePath = path.join(process.cwd(), 'manager', 'dist');
    const indexPath = path.join(basePath, 'index.html');
    const indexHtml = fs.readFileSync(indexPath, 'utf8');
    // Resolve the persisted allowlist with a short cache. The database decision
    // overrides ENV bootstrap after the first save, without adding a query for every asset.
    this.router.use(async (_req, res, next) => {
      const embedding = await this.embeddingService.policy();
      if (embedding.enabled) res.removeHeader('X-Frame-Options');
      else res.set('X-Frame-Options', 'DENY');
      res.set('Content-Security-Policy', embedding.contentSecurityPolicy);
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Referrer-Policy', 'no-referrer');
      res.set('Permissions-Policy', embedding.permissionsPolicy);
      res.set('X-Connect-Manager-Embedding', embedding.enabled ? 'enabled' : 'disabled');
      res.set('X-Connect-Manager-Frame-Ancestors', embedding.frameAncestors);
      next();
    });

    // Runtime configuration is emitted by the API container so production can
    // hide unfinished screens through ENV without rebuilding the Manager.
    this.router.get('/assets/runtime-config.js', async (_req, res) => {
      const overrides = await this.optionalServices.featureFlags().catch(() => ({}));
      const config = JSON.stringify(managerRuntimeConfig(await this.embeddingService.policy(), overrides)).replace(
        /</g,
        '\\u003c',
      );
      res
        .status(200)
        .type('application/javascript')
        .set('Cache-Control', 'no-store, max-age=0')
        .send(`window.__CONNECT_WEB__ = Object.freeze(${config});\n`);
    });

    // Same-origin documentation facade. Upstream host comes only from ENV.
    if (envBoolean('MANAGER_FEATURE_DOCS', true)) {
      const docsInternalUrl =
        process.env.ARGWS_CONNECT_DOCS_INTERNAL_URL?.trim() || 'http://docs-argws-connect-production:8080';
      const docsBasePath = process.env.ARGWS_CONNECT_DOCS_INTERNAL_BASE_PATH?.trim() || '/manager/docs';

      this.router.use('/docs', async (req, res) => {
        if (!['GET', 'HEAD'].includes(req.method)) {
          return res.status(405).send('Method Not Allowed');
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10_000);
        try {
          const target = internalDocsTarget(docsInternalUrl, req.url);
          const upstream = await fetch(target, {
            method: req.method,
            signal: controller.signal,
            redirect: 'manual',
            headers: {
              accept: req.get('accept') || '*/*',
              'accept-language': req.get('accept-language') || 'pt-BR,pt;q=0.9',
              ...(req.get('if-none-match') ? { 'if-none-match': req.get('if-none-match') as string } : {}),
              ...(req.get('if-modified-since') ? { 'if-modified-since': req.get('if-modified-since') as string } : {}),
              ...(req.get('range') ? { range: req.get('range') as string } : {}),
            },
          });

          const location = upstream.headers.get('location');
          if (location) {
            const redirected = new URL(location, target);
            if (redirected.origin !== target.origin || redirected.username || redirected.password) {
              await upstream.body?.cancel();
              return res.status(502).type('text/plain').send('Redirecionamento externo da documentação recusado.');
            }
            res.set('location', `${docsBasePath.replace(/\/$/, '')}${redirected.pathname}${redirected.search}`);
          }

          res.status(upstream.status);
          for (const header of [
            'content-type',
            'cache-control',
            'etag',
            'last-modified',
            'content-range',
            'accept-ranges',
          ]) {
            const value = upstream.headers.get(header);
            if (value) res.set(header, value);
          }

          res.set('X-Connect-Docs-Proxy', 'internal');
          if (req.method === 'HEAD' || upstream.status === 304) return res.end();
          const body = Buffer.from(await upstream.arrayBuffer());
          return res.send(body);
        } catch {
          return res.status(502).type('text/plain').send('Documentação interna temporariamente indisponível.');
        } finally {
          clearTimeout(timeout);
        }
      });
    }

    this.router.use(
      express.static(basePath, {
        dotfiles: 'deny',
        index: false,
      }),
    );

    this.router.get('*', (_req, res) => {
      res.status(200).type('html').send(indexHtml);
    });
  }
}
