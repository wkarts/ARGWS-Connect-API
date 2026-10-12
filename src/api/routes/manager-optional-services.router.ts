import { globalAdmin } from '@api/routes/manager-embedding.router';
import {
  ManagerOptionalServicesService,
  optionalServicesAdminError,
} from '@api/services/manager-optional-services.service';
import { Request, Response, Router } from 'express';

export class ManagerOptionalServicesRouter {
  public readonly router = Router();
  constructor(private readonly service: ManagerOptionalServicesService) {
    this.router.use(globalAdmin);
    this.router.get('/services', (_req, res) => void this.list(res));
    this.router.put('/services/:service', (req, res) => void this.update(req, res));
  }
  private fail(res: Response, error: unknown): void {
    const failure = optionalServicesAdminError(error);
    res.status(failure.status).json({ error: failure.error });
  }
  private async list(res: Response): Promise<void> {
    try {
      res.set('Cache-Control', 'no-store');
      res.json({ services: await this.service.listing() });
    } catch (error) {
      this.fail(res, error);
    }
  }
  private async update(req: Request, res: Response): Promise<void> {
    try {
      res.set('Cache-Control', 'no-store');
      const input = req.body;
      if (
        !input ||
        typeof input !== 'object' ||
        Array.isArray(input) ||
        Object.keys(input).some((key) => !['version', 'enabled', 'deferUntilRestart'].includes(key))
      ) {
        res.status(400).json({ error: 'Configuração inválida.' });
        return;
      }
      const service = await this.service.save({
        service: String(req.params.service || ''),
        version: input.version,
        enabled: input.enabled,
        deferUntilRestart: input.deferUntilRestart,
      });
      res.json(service);
    } catch (error) {
      this.fail(res, error);
    }
  }
}
