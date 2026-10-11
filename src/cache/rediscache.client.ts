import { CacheConf, CacheConfRedis, configService } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { createClient, RedisClientType } from 'redis';

class Redis {
  private logger = new Logger('Redis');
  private client: RedisClientType = null;
  private conf: CacheConfRedis;
  private connecting: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempts = 0;

  constructor() {
    this.conf = configService.get<CacheConf>('CACHE')?.REDIS;
  }

  getConnection(): RedisClientType {
    // RedisCache instances keep this reference. Never replace it after an
    // error: that would orphan sockets and reconnect loops across instances.
    if (!this.client) {
      this.client = createClient({ url: this.conf.URI });
      this.client.on('connect', () => this.logger.verbose('redis connecting'));
      this.client.on('ready', () => {
        this.retryAttempts = 0;
        this.logger.verbose('redis ready');
      });
      this.client.on('error', (error: Error) => this.logger.error(error));
      this.client.on('end', () => this.logger.verbose('redis connection ended'));
    }
    this.ensureConnected();
    return this.client;
  }

  private ensureConnected(): void {
    if (!this.client || this.client.isOpen || this.connecting || this.retryTimer) return;
    try {
      // connect() is asynchronous; synchronous try/catch alone never catches
      // its rejection. Keep one in-flight attempt and one client identity.
      this.connecting = this.client
        .connect()
        .then(() => {
          this.retryAttempts = 0;
        })
        .catch((error: unknown) => {
          this.logger.error(error);
          this.scheduleRetry();
        })
        .finally(() => {
          this.connecting = null;
        });
    } catch (error) {
      this.logger.error(error);
      this.scheduleRetry();
    }
  }

  private scheduleRetry(): void {
    if (this.retryTimer) return;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.retryAttempts++, 5));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.ensureConnected();
    }, delay);
    this.retryTimer.unref?.();
  }
}

export const redisClient = new Redis();
