import { Module } from '@nestjs/common';

import { SelfWriteRegistryModule } from '../../common/self-write-registry.module';
import { AudiobookChaptersModule } from '../audiobook-chapters/audiobook-chapters.module';
import { BookConsolidationModule } from '../book-consolidation/book-consolidation.module';
import { BookModule } from '../book/book.module';
import { FileWriteModule } from '../file-write/file-write.module';
import { JobsModule } from '../jobs/jobs.module';
import { MetadataModule } from '../metadata/metadata.module';
import { PathModule } from '../path/path.module';
import { ReadAloudAlignmentModule } from '../read-aloud-alignment/read-aloud-alignment.module';
import { UserModule } from '../user/user.module';
import { AudiobookConversionJobSource } from './audiobook-conversion-job-source';
import { AudiobookConversionController } from './audiobook-conversion.controller';
import { AudiobookConversionPlanner } from './audiobook-conversion.planner';
import { AudiobookConversionRepository } from './audiobook-conversion.repository';
import { AudiobookConversionService } from './audiobook-conversion.service';
import { AudiobookConverterService } from './audiobook-converter.service';
import { AudiobookSwapService } from './audiobook-swap.service';
import { ConversionDataRepository } from './conversion-data.repository';
import { ConversionWorkspace } from './conversion-workspace.service';

@Module({
  imports: [
    AudiobookChaptersModule,
    BookConsolidationModule,
    BookModule,
    FileWriteModule,
    JobsModule,
    MetadataModule,
    PathModule,
    ReadAloudAlignmentModule,
    SelfWriteRegistryModule,
    UserModule,
  ],
  controllers: [AudiobookConversionController],
  providers: [
    AudiobookConversionJobSource,
    AudiobookConversionPlanner,
    AudiobookConversionRepository,
    AudiobookConversionService,
    AudiobookConverterService,
    AudiobookSwapService,
    ConversionDataRepository,
    ConversionWorkspace,
  ],
})
export class AudiobookConversionModule {}
