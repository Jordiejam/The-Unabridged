import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';

import { audiobookConversionConfig } from '../../config/config';

/** One folder per conversion, outside every library, where the M4B is made. */
@Injectable()
export class ConversionWorkspace {
  constructor(@Inject(audiobookConversionConfig.KEY) private readonly config: ConfigType<typeof audiobookConversionConfig>) {}

  async root(): Promise<string> {
    await mkdir(this.config.workRoot, { recursive: true });
    return this.config.workRoot;
  }

  async prepare(jobId: string): Promise<{ folder: string; output: string }> {
    const folder = join(await this.root(), jobId);
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder);
    return { folder, output: join(folder, 'audiobook.m4b') };
  }

  async remove(jobId: string): Promise<void> {
    await rm(join(this.config.workRoot, jobId), { recursive: true, force: true });
  }

  /** Clears folders whose job is over, which only a crash leaves behind. */
  async removeAllExcept(jobIds: readonly string[]): Promise<number> {
    const kept = new Set(jobIds);
    const stale = (await readdir(await this.root())).filter((name) => !kept.has(name));
    for (const name of stale) await this.remove(name);
    return stale.length;
  }
}
