import { Inject, Injectable } from '@nestjs/common'
import { OBJECT_STORAGE_PORT, type ObjectStoragePort } from '../storage/object-storage.port'

@Injectable()
export class ObjectStorageReader {
  constructor(@Inject(OBJECT_STORAGE_PORT) private readonly storage: ObjectStoragePort) {}
  read(objectKey: string) { return this.storage.readObject(objectKey) }
}
