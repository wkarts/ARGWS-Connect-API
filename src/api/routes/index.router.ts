import { metaCloudMetrics } from '@api/compat/meta-cloud/meta-cloud.metrics';
import { MetaCloudAdminRouter } from '@api/compat/meta-cloud/meta-cloud.router';
import { MetaCloudGraphRouter } from '@api/compat/meta-cloud/meta-cloud-graph.router';
import { authGuard } from '@api/guards/auth.guard';
import { instanceExistsGuard, instanceLoggedGuard } from '@api/guards/instance.guard';
import Telemetry from '@api/guards/telemetry.guard';
import { ChannelRouter } from '@api/integrations/channel/channel.router';
import { findHubChannelBoundary } from '@api/integrations/channel/findhub/findhub-boundary.guard';
import { ChatbotRouter } from '@api/integrations/chatbot/chatbot.router';
import { EventRouter } from '@api/integrations/event/event.router';
import { StorageRouter } from '@api/integrations/storage/storage.router';
import {
  managerEmbeddingService,
  managerOptionalServicesService,
  managerStorageService,
  traccarManagerService,
  transcriptionService,
  waMonitor,
} from '@api/server.module';
import { observeOperations } from '@api/services/operations.service';
import { configService, ConfigSessionPhone, Database, Facebook } from '@config/env.config';
import { fetchLatestWaWebVersion } from '@utils/fetchLatestWaWebVersion';
import { HttpStatus } from '@utils/http-status';
import express, { NextFunction, Request, Response, Router } from 'express';
import fs from 'fs';
import path from 'path';

import { BusinessRouter } from './business.router';
import { CallRouter } from './call.router';
import { ChatRouter } from './chat.router';
import { DiagnosticsRouter } from './diagnostics.router';
import { GroupRouter } from './group.router';
import { InstanceRouter } from './instance.router';
import { LabelRouter } from './label.router';
import { LocalTemplateRouter } from './local-template.router';
import { ManagerEmbeddingRouter } from './manager-embedding.router';
import { ManagerOptionalServicesRouter } from './manager-optional-services.router';
import { ManagerStorageRouter } from './manager-storage.router';
import { ManagerTraccarRouter } from './manager-traccar.router';
import { OperationsRouter } from './operations.router';
import { ProxyRouter } from './proxy.router';
import { MessageRouter } from './sendMessage.router';
import { SettingsRouter } from './settings.router';
import { SpeechRouter } from './speech.router';
import { TemplateRouter } from './template.router';
import { TranscriptionRouter } from './transcription.router';
import { ViewsRouter } from './view.router';

const router: Router = Router();
router.use(observeOperations);
router.use('/operations', new OperationsRouter().router);
router.use('/diagnostics', new DiagnosticsRouter().router);
router.use('/manager-api/v1', new ManagerEmbeddingRouter(managerEmbeddingService).router);
router.use('/manager-api/v1', new ManagerOptionalServicesRouter(managerOptionalServicesService).router);
router.use('/manager-api/v1', new ManagerStorageRouter(managerStorageService).router);
router.use('/manager-api/v1', new ManagerTraccarRouter(traccarManagerService).router);
const serverConfig = configService.get('SERVER');
const databaseConfig = configService.get<Database>('DATABASE');
// Authenticate first: a private instance must never be enumerable by an anonymous request.
const guards = [authGuard['apikey'], instanceExistsGuard, instanceLoggedGuard, findHubChannelBoundary];

const telemetry = new Telemetry();

const packageJson = JSON.parse(fs.readFileSync('./package.json', 'utf8'));

// Middleware for metrics IP whitelist
const metricsIPWhitelist = (req: Request, res: Response, next: NextFunction) => {
  const metricsConfig = configService.get('METRICS');
  const allowedIPs = metricsConfig.ALLOWED_IPS?.split(',').map((ip) => ip.trim()) || ['127.0.0.1'];
  // req.ip respects the configured trusted-proxy policy, unlike raw headers.
  const clientIP = String(req.ip || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (!allowedIPs.some((ip) => ip.replace(/^::ffff:/, '') === clientIP)) {
    return res.status(403).send('Forbidden: IP not allowed');
  }

  next();
};

// Middleware for metrics Basic Authentication
const metricsBasicAuth = (req: Request, res: Response, next: NextFunction) => {
  const metricsConfig = configService.get('METRICS');
  const metricsUser = metricsConfig.USER;
  const metricsPass = metricsConfig.PASSWORD;

  if (!metricsUser || !metricsPass) {
    return res.status(500).send('Metrics authentication not configured');
  }

  const auth = req.get('Authorization');
  if (!auth || !auth.startsWith('Basic ')) {
    res.set('WWW-Authenticate', 'Basic realm="ARGWS Connect API Metrics"');
    return res.status(401).send('Authentication required');
  }

  const credentials = Buffer.from(auth.slice(6), 'base64').toString();
  const [user, pass] = credentials.split(':');

  if (user !== metricsUser || pass !== metricsPass) {
    return res.status(401).send('Invalid credentials');
  }

  next();
};

// Expose Prometheus metrics when enabled by env flag
const metricsConfig = configService.get('METRICS');
if (metricsConfig.ENABLED) {
  const metricsMiddleware = [];

  // Add IP whitelist if configured
  if (metricsConfig.ALLOWED_IPS) {
    metricsMiddleware.push(metricsIPWhitelist);
  }

  // Add Basic Auth if required
  if (metricsConfig.AUTH_REQUIRED) {
    metricsMiddleware.push(metricsBasicAuth);
  }

  router.get('/metrics', ...metricsMiddleware, async (req, res) => {
    res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate');

    const escapeLabel = (value: unknown) =>
      String(value ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/\n/g, '\\n')
        .replace(/"/g, '\\"');

    const lines: string[] = [];

    const clientName = databaseConfig.CONNECTION.CLIENT_NAME || 'unknown';
    const serverUrl = serverConfig.URL || '';

    // environment info
    lines.push('# HELP connect_environment_info Environment information');
    lines.push('# TYPE connect_environment_info gauge');
    lines.push(
      `connect_environment_info{version="${escapeLabel(packageJson.version)}",clientName="${escapeLabel(
        clientName,
      )}",serverUrl="${escapeLabel(serverUrl)}"} 1`,
    );

    const instances = (waMonitor && waMonitor.waInstances) || {};
    const instanceEntries = Object.entries(instances);

    // total instances
    lines.push('# HELP connect_instances_total Total number of instances');
    lines.push('# TYPE connect_instances_total gauge');
    lines.push(`connect_instances_total ${instanceEntries.length}`);

    // per-instance status
    lines.push('# HELP connect_instance_up 1 if instance state is open, else 0');
    lines.push('# TYPE connect_instance_up gauge');
    lines.push('# HELP connect_instance_state Instance state as a labelled metric');
    lines.push('# TYPE connect_instance_state gauge');

    for (const [name, instance] of instanceEntries) {
      const state = instance?.connectionStatus?.state || 'unknown';
      const integration = instance?.integration || '';
      const up = state === 'open' ? 1 : 0;

      lines.push(
        `connect_instance_up{instance="${escapeLabel(name)}",integration="${escapeLabel(integration)}"} ${up}`,
      );
      lines.push(
        `connect_instance_state{instance="${escapeLabel(name)}",integration="${escapeLabel(
          integration,
        )}",state="${escapeLabel(state)}"} 1`,
      );
    }

    lines.push(...metaCloudMetrics.prometheusLines());
    res.send(lines.join('\n') + '\n');
  });
}

if (!serverConfig.DISABLE_MANAGER)
  router.use('/manager', new ViewsRouter(managerEmbeddingService, managerOptionalServicesService).router);

const managerAssetsPath = path.join(process.cwd(), 'manager', 'dist', 'assets');
router.use(
  '/assets',
  express.static(managerAssetsPath, {
    dotfiles: 'deny',
    fallthrough: true,
    index: false,
    maxAge: '1h',
  }),
);

router
  .use((req, res, next) => telemetry.collectTelemetry(req, res, next))

  .get('/health', (_req, res) => {
    res.status(HttpStatus.OK).json({
      status: 'ok',
      service: 'ARGWS Connect API',
      version: packageJson.version,
      uptime: Math.floor(process.uptime()),
    });
  })
  .get('/', async (req, res) => {
    const documentationUrl = process.env.ARGWS_CONNECT_DOCS_PUBLIC_URL?.trim();

    res.status(HttpStatus.OK).json({
      status: HttpStatus.OK,
      message: 'Welcome to the Connect API, it is working!',
      version: packageJson.version,
      clientName: configService.get<ConfigSessionPhone>('CONFIG_SESSION_PHONE').CLIENT,
      manager: !serverConfig.DISABLE_MANAGER ? `${req.protocol}://${req.get('host')}/manager` : undefined,
      ...(documentationUrl ? { documentation: documentationUrl } : {}),
      whatsappWebVersion: (await fetchLatestWaWebVersion({})).version.join('.'),
    });
  })
  .post('/verify-creds', authGuard['apikey'], async (req, res) => {
    const facebookConfig = configService.get<Facebook>('FACEBOOK');
    return res.status(HttpStatus.OK).json({
      status: HttpStatus.OK,
      message: 'Credentials are valid',
      facebookAppId: facebookConfig.APP_ID,
      facebookConfigId: facebookConfig.CONFIG_ID,
      facebookUserToken: facebookConfig.USER_TOKEN,
    });
  })
  .use('/graph', new MetaCloudGraphRouter().router)
  .use('/compat/meta', new MetaCloudAdminRouter().router)
  .use('/instance', new InstanceRouter(configService, ...guards).router)
  .use('/message', new MessageRouter(...guards).router)
  .use('/call', new CallRouter(...guards).router)
  .use('/chat', new ChatRouter(...guards).router)
  .use('/business', new BusinessRouter(...guards).router)
  .use('/group', new GroupRouter(...guards).router)
  .use('/localTemplate', new LocalTemplateRouter(...guards).router)
  .use('/template', new TemplateRouter(configService, ...guards).router)
  .use('/settings', new SettingsRouter(...guards).router)
  .use('/v1/speech/instances/:instanceName', new SpeechRouter(transcriptionService, authGuard['apikey']).router)
  .use('/v1/speech', new SpeechRouter(transcriptionService, authGuard['apikey']).router)
  .use('/v1/transcriptions', new TranscriptionRouter(transcriptionService, authGuard['apikey']).router)
  .use('/proxy', new ProxyRouter(...guards).router)
  .use('/label', new LabelRouter(...guards).router)
  .use('', new ChannelRouter(configService, ...guards).router)
  .use('', new EventRouter(configService, ...guards).router)
  .use('', new ChatbotRouter(...guards).router)
  .use('', new StorageRouter(...guards).router);

export { HttpStatus, router };
