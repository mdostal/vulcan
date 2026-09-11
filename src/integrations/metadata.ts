import { promises as fs } from 'fs';
import * as yaml from 'js-yaml';
import { atomicWriteWithBackup } from './file-utils';

export interface GodMetadata {
  id: string;
  name?: string;
  [key: string]: unknown;
}

export interface GodsConfig {
  gods?: GodMetadata[];
  [key: string]: unknown;
}

export class MetadataManager {
  constructor(private configPath: string) {}

  async load(): Promise<GodsConfig> {
    try {
      const content = await fs.readFile(this.configPath, 'utf8');
      return (yaml.load(content) as GodsConfig) || {};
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

  async save(config: GodsConfig): Promise<void> {
    const yamlStr = yaml.dump(config);
    await atomicWriteWithBackup(this.configPath, yamlStr);
  }

  async addGod(god: GodMetadata): Promise<void> {
    const config = await this.load();
    if (!config.gods) {
      config.gods = [];
    }
    const idx = config.gods.findIndex((g: GodMetadata) => g.id === god.id);
    if (idx !== -1) {
      config.gods[idx] = god;
    } else {
      config.gods.push(god);
    }
    await this.save(config);
  }

  async removeGod(id: string): Promise<void> {
    const config = await this.load();
    if (!config.gods) return;
    config.gods = config.gods.filter((g: GodMetadata) => g.id !== id);
    await this.save(config);
  }
}
