import 'reflect-metadata'
import { ConfigService } from '@nestjs/config'
import { createApp } from './app.factory'

async function bootstrap(): Promise<void> {
  const app = await createApp()
  const config = app.get(ConfigService)
  const host = config.get<string>('API_HOST', '0.0.0.0')
  const port = config.get<number>('API_PORT', 3001)

  await app.listen(port, host)
}

void bootstrap()
