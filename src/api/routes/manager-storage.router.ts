import { globalAdmin } from '@api/routes/manager-embedding.router';
import { ManagerStorageError, ManagerStorageService } from '@api/services/manager-storage.service';
import { Request, Response, Router } from 'express';

export class ManagerStorageRouter {
  public readonly router = Router();

  constructor(private readonly service: ManagerStorageService) {
    this.router.use(globalAdmin);
    this.router.get('/storage/overview', (req, res) => void this.overview(req, res));
    this.router.get('/storage/policy', (_req, res) => void this.policy(res));
    this.router.get('/storage/executions', (req, res) => void this.executions(req, res));
    this.router.put('/storage/policy', (req, res) => void this.savePolicy(req, res));
    this.router.post('/storage/cleanup/preview', (req, res) => void this.preview(req, res));
    this.router.post('/storage/cleanup', (req, res) => void this.cleanup(req, res));
  }

  private async executions(req: Request, res: Response) {
    try {
      if (Object.keys(req.query).some((key) => !['page', 'limit', 'until'].includes(key)))
        throw new ManagerStorageError('Filtros de execução desconhecidos.', 400);
      const numeric = (value: unknown, fallback: number) => {
        if (value === undefined) return fallback;
        if (typeof value !== 'string' || !/^\d{1,6}$/.test(value))
          throw new ManagerStorageError('Paginação de execuções inválida.', 400);
        return Number(value);
      };
      const untilValue = req.query.until;
      if (untilValue !== undefined && typeof untilValue !== 'string')
        throw new ManagerStorageError('Janela de tempo inválida.', 400);
      const until = typeof untilValue === 'string' ? untilValue : undefined;
      res.set('Cache-Control', 'no-store');
      res.json(
        await this.service.cleanupHistory({
          page: numeric(req.query.page, 1),
          limit: numeric(req.query.limit, 100),
          ...(until ? { until } : {}),
        }),
      );
    } catch (error) {
      this.fail(error, res);
    }
  }

  private async policy(res: Response) {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await this.service.cleanupPolicy());
    } catch (error) {
      this.fail(error, res);
    }
  }

  private async savePolicy(req: Request, res: Response) {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await this.service.saveCleanupPolicy(req.body));
    } catch (error) {
      this.fail(error, res);
    }
  }

  private async overview(req: Request, res: Response) {
    try {
      const instanceId = String(req.query.instanceId || '').trim() || undefined;
      res.set('Cache-Control', 'no-store');
      res.set('X-Content-Type-Options', 'nosniff');
      res.json(await this.service.overview(instanceId));
    } catch (error) {
      this.fail(error, res);
    }
  }

  private async preview(req: Request, res: Response) {
    try {
      res.set('Cache-Control', 'no-store');
      res.set('X-Content-Type-Options', 'nosniff');
      res.json(await this.service.cleanupPreview(req.body || {}));
    } catch (error) {
      this.fail(error, res);
    }
  }

  private async cleanup(req: Request, res: Response) {
    try {
      res.set('Cache-Control', 'no-store');
      res.set('X-Content-Type-Options', 'nosniff');
      res.json(await this.service.cleanup(req.body || {}));
    } catch (error) {
      this.fail(error, res);
    }
  }

  private fail(error: unknown, res: Response) {
    const known = error instanceof ManagerStorageError;
    res.status(known ? error.status : 503).json({
      error: known ? error.message : 'Armazenamento temporariamente indisponível.',
    });
  }
}
