process.env.NODE_ENV ??= 'test'
process.env.DATABASE_URL ??=
  'postgresql://test:test@127.0.0.1:5433/hsd_test?schema=public'
