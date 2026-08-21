import { Module } from '@nestjs/common'
import { MemoryObjectStorageAdapter } from './memory-object-storage.adapter'
import { OBJECT_STORAGE_PORT } from './object-storage.port'
import { S3CompatibleObjectStorageAdapter } from './s3-compatible-object-storage.adapter'

@Module({
  providers: [MemoryObjectStorageAdapter, S3CompatibleObjectStorageAdapter, {
    provide: OBJECT_STORAGE_PORT,
    inject: [MemoryObjectStorageAdapter, S3CompatibleObjectStorageAdapter],
    useFactory: (memory: MemoryObjectStorageAdapter, s3: S3CompatibleObjectStorageAdapter) =>
      process.env.OBJECT_STORAGE_DRIVER === 'memory' && process.env.NODE_ENV === 'test' ? memory : s3,
  }],
  exports: [OBJECT_STORAGE_PORT],
})
export class StorageModule {}
