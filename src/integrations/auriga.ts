import { promises as fs } from 'fs';
import * as yaml from 'js-yaml';
import { atomicWriteWithBackup } from './file-utils';

export interface Route {
  path: string;
  target: string;
  [key: string]: unknown;
}

export interface AurigaConfig {
  routes?: Route[];
  [key: string]: unknown;
}

export class AurigaManager {
  constructor(private configPath: string) {}

  async load(): Promise<AurigaConfig> {
    try {
      const content = await fs.readFile(this.configPath, 'utf8');
      return (yaml.load(content) as AurigaConfig) || {};
    } catch (e: unknown) {
      if (
        typeof e === 'object' &&
        e !== null &&
        'code' in e &&
        (e as Record<string, unknown>).code === 'ENOENT'
      )
        return {};
      throw e;
    }
  }

  async save(config: AurigaConfig): Promise<void> {
    const yamlStr = yaml.dump(config);
    await atomicWriteWithBackup(this.configPath, yamlStr);
  }

  async addRoute(route: Route): Promise<void> {
    const config = await this.load();
    if (!config.routes) {
      config.routes = [];
    }
    const idx = config.routes.findIndex((r: Route) => r.path === route.path);
    if (idx !== -1) {
      config.routes[idx] = route;
    } else {
      config.routes.push(route);
    }
    await this.save(config);
  }

  async removeRoute(path: string): Promise<void> {
    const config = await this.load();
    if (!config.routes) return;
    config.routes = config.routes.filter((r: Route) => r.path !== path);
    await this.save(config);
  }
}
