import 'reflect-metadata'
import { ConfigService } from '@nestjs/config'
import { createApp } from './app.factory'

async function bootstrap(): Promise<void> {
  const app = await createApp()
  const config = app.get(ConfigService)
  const host = config.getOrThrow<string>('API_HOST')
  const port = config.getOrThrow<number>('API_PORT')

  await app.listen(port, host)
}

void bootstrap()
