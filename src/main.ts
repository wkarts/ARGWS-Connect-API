import { ProviderFiles } from '@api/provider/sessions';
import { PrismaRepository } from '@api/repository/repository.service';
import { HttpStatus, router } from '@api/routes/index.router';
import {
  eventManager,
  managerOptionalServicesService,
  managerStorageService,
  statusBroadcastRetentionService,
  transcriptionService,
  videoMediaService,
  voiceMediaService,
  waMonitor,
} from '@api/server.module';
import { Auth, configService, Cors, HttpServer, ProviderSession, Webhook } from '@config/env.config';
import { onUnexpectedError } from '@config/error.config';
import { Logger } from '@config/logger.config';
import { ROOT_DIR } from '@config/path.config';
import { ServerUP } from '@utils/server-up';
import axios from 'axios';
import compression from 'compression';
import cors from 'cors';
import express, { json, NextFunction, Request, Response, urlencoded } from 'express';
import { readFileSync } from 'fs';
import { join } from 'path';

import { isExpectedInstanceNotFound, observeDiagnostics } from './diagnostics/diagnostic-http';
import { diagnostics } from './diagnostics/diagnostics.service';

async function initWA() {
  await waMonitor.loadInstance();
}

async function bootstrap() {
  const logger = new Logger('SERVER');
  const app = express();

  await diagnostics.start(JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf8')).version);
  onUnexpectedError();
  app.use(observeDiagnostics);

  let providerFiles: ProviderFiles = null;
  if (configService.get<ProviderSession>('PROVIDER').ENABLED) {
    providerFiles = new ProviderFiles(configService);
    await providerFiles.onModuleInit();
    logger.info('Provider:Files - ON');
  }

  const prismaRepository = new PrismaRepository(configService);
  await prismaRepository.onModuleInit();
  // An explicit database policy overrides deployment defaults without requiring
  // an .env edit; legacy installations remain unchanged until an admin acts.
  await managerOptionalServicesService.restore();
  // Audio queue initialization must not delay HTTP and WhatsApp startup when
  // the speech broker is slow or unavailable. Audio requests check readiness.
  void transcriptionService.init().catch((error) => {
    logger.warn('Fila de transcrição indisponível durante a inicialização: ' + (error?.message || error));
  });

  const speechJson = json({ limit: '64kb' });
  const speechForm = urlencoded({ extended: false, limit: '64kb', parameterLimit: 32 });

  app.use(
    cors({
      origin(requestOrigin, callback) {
        const { ORIGIN } = configService.get<Cors>('CORS');
        if (ORIGIN.includes('*')) {
          return callback(null, true);
        }
        if (ORIGIN.indexOf(requestOrigin) !== -1) {
          return callback(null, true);
        }
        return callback(new Error('Not allowed by CORS'));
      },
      methods: [...configService.get<Cors>('CORS').METHODS],
      credentials: configService.get<Cors>('CORS').CREDENTIALS,
      exposedHeaders: ['X-Request-Id', 'Retry-After'],
    }),
    // Speech metadata never needs the large media payload budget used by other APIs.
    (req: Request, res: Response, next: NextFunction) => {
      if (!/^\/v1\/(?:speech|transcriptions)(?:\/|$)/.test(req.path)) return next();
      speechJson(req, res, (error) => (error ? next(error) : speechForm(req, res, next)));
    },
    urlencoded({ extended: true, limit: '136mb' }),
    json({ limit: '136mb' }),
    compression(),
  );

  app.set('view engine', 'hbs');
  app.set('views', join(ROOT_DIR, 'views'));
  app.use(express.static(join(ROOT_DIR, 'public')));

  app.use('/store', express.static(join(ROOT_DIR, 'store')));

  app.use('/', router);

  app.use(
    (err: Error, req: Request, res: Response, next: NextFunction) => {
      if (err) {
        const expectedMissingInstance = isExpectedInstanceNotFound(err, res);
        if (!expectedMissingInstance) {
          diagnostics.record({ code: 'runtime.error', component: 'http', error: err });
        }
        const webhook = configService.get<Webhook>('WEBHOOK');

        if (
          !expectedMissingInstance &&
          webhook.EVENTS.ERRORS_WEBHOOK &&
          webhook.EVENTS.ERRORS_WEBHOOK != '' &&
          webhook.EVENTS.ERRORS
        ) {
          const tzoffset = new Date().getTimezoneOffset() * 60000; //offset in milliseconds
          const localISOTime = new Date(Date.now() - tzoffset).toISOString();
          const now = localISOTime;
          const globalApiKey = configService.get<Auth>('AUTHENTICATION').API_KEY.KEY;
          const serverUrl = configService.get<HttpServer>('SERVER').URL;

          const errorLogData = {
            event: 'error',
            data: {
              error: err['error'] || 'Internal Server Error',
              message: err['message'] || 'Internal Server Error',
              status: err['status'] || 500,
              response: {
                message: err['message'] || 'Internal Server Error',
              },
            },
            date_time: now,
            server_url: serverUrl,
          };

          logger.error(errorLogData);

          const errorData = {
            ...errorLogData,
            api_key: globalApiKey,
          };

          const baseURL = webhook.EVENTS.ERRORS_WEBHOOK;
          const httpService = axios.create({ baseURL });

          // Error-reporting webhooks are optional and must never leak a rejected
          // Promise into the global unhandledRejection handler or block HTTP.
          void httpService.post('', errorData, { timeout: 10_000 }).catch((deliveryError) => {
            logger.warn(deliveryError);
          });
        }

        return res.status(err['status'] || 500).json({
          status: err['status'] || 500,
          error: err['error'] || 'Internal Server Error',
          ...(expectedMissingInstance ? { code: 'INSTANCE_NOT_FOUND' } : {}),
          response: {
            message: err['message'] || 'Internal Server Error',
          },
        });
      }

      next();
    },
    (req: Request, res: Response, next: NextFunction) => {
      const { method, url } = req;

      res.status(HttpStatus.NOT_FOUND).json({
        status: HttpStatus.NOT_FOUND,
        error: 'Not Found',
        response: {
          message: [`Cannot ${method.toUpperCase()} ${url}`],
        },
      });

      next();
    },
  );

  const httpServer = configService.get<HttpServer>('SERVER');

  ServerUP.app = app;
  let server = ServerUP[httpServer.TYPE];

  if (server === null) {
    logger.warn('SSL cert load failed — falling back to HTTP.');
    logger.info("Ensure 'SSL_CONF_PRIVKEY' and 'SSL_CONF_FULLCHAIN' env vars point to valid certificate files.");

    httpServer.TYPE = 'http';
    server = ServerUP[httpServer.TYPE];
  }

  eventManager.init(server);
  voiceMediaService.attach(server);
  videoMediaService.attach(server);

  server.listen(httpServer.PORT, () => logger.log(httpServer.TYPE.toUpperCase() + ' - ON: ' + httpServer.PORT));

  // Leave the WhatsApp sessions and databases intact. Admission closes first;
  // broker subscriptions and diagnostic buffers drain before Docker's grace
  // period expires. No logout, delete, volume reset, or queue purge.
  let stopping = false;
  const gracefulShutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info('Shutdown initiated: ' + signal);
    eventManager.kafka.status = false;
    eventManager.rabbitmq.status = false;
    eventManager.nats.status = false;
    const httpClosed = new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    const elapsed = (milliseconds: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, milliseconds);
        timer.unref?.();
      });
    const closed = await Promise.race([httpClosed.then(() => true), elapsed(60_000).then(() => false)]);
    if (!closed) {
      logger.warn('HTTP grace period elapsed; closing remaining HTTP connections.');
      server.closeAllConnections?.();
    }
    await Promise.race([
      Promise.allSettled([
        transcriptionService.shutdown(),
        eventManager.kafka.disable(),
        eventManager.rabbitmq.cleanup(),
        (async () => {
          const connection = eventManager.nats.natsClient;
          eventManager.nats.natsClient = null;
          if (connection) await connection.drain();
        })(),
      ]).then(() => undefined),
      elapsed(25_000),
    ]);
    await Promise.race([diagnostics.flush(), elapsed(8_000)]).catch(() => undefined);
    process.exit(0);
  };
  process.once('SIGTERM', () => {
    void gracefulShutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void gracefulShutdown('SIGINT');
  });

  // Reconcile only explicit administrator choices after boot. Start/stop is
  // delegated to the allowlisted host agent and never blocks HTTP readiness.
  const reconcileTimer = setTimeout(() => {
    if (!stopping) void managerOptionalServicesService.reconcile().catch(() => undefined);
  }, 45_000);
  reconcileTimer.unref?.();

  // Durable policy and leader lease replace the unconditional fixed-timer pruning.
  managerStorageService.startScheduler((retentionSeconds) => statusBroadcastRetentionService.prune(retentionSeconds));

  initWA().catch((error) => {
    logger.error(error);
  });
}

bootstrap().catch(async (error) => {
  diagnostics.record({ code: 'runtime.error', component: 'main', error });
  await diagnostics.flush();
  process.exitCode = 1;
});
