import { ConfigService } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkerModule } from '../src/worker.module'

describe('WorkerModule configuration', () => {
  let moduleRef: Awaited<ReturnType<ReturnType<typeof Test.createTestingModule>['compile']>> | undefined

  afterEach(async () => {
    await moduleRef?.close()
    moduleRef = undefined
  })

  it('boots providers that depend on ConfigService', async () => {
    moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile()

    expect(moduleRef.get(ConfigService)).toBeInstanceOf(ConfigService)
  })
})
