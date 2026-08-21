import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
import { AuditService } from '../src/audit/audit.service'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for content HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('content HTTP API', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication

  beforeAll(async () => {
    await prisma.$connect()
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })

  beforeEach(async () => resetDatabase(prisma))

  afterAll(async () => {
    await app?.close()
    await prisma.$disconnect()
  })

  async function login(username: string) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: username, password: 'safe-password' },
    })
    expect(response.statusCode).toBe(201)
    return {
      cookie: authCookies(response.headers['set-cookie']),
      origin: testOrigin,
      'x-csrf-token': response.json().csrfToken as string,
      'x-request-id': `content-${username}`,
    }
  }

  async function createAndPublish(
    headers: Awaited<ReturnType<typeof login>>,
    content: Record<string, unknown>,
  ) {
    const created = await app.inject({
      method: 'POST', url: '/api/v1/admin/content', headers, payload: content,
    })
    expect(created.statusCode).toBe(201)
    const contentId = created.json().id as string
    const submitted = await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${contentId}/submit-review`, headers,
      payload: { expectedVersion: created.json().version },
    })
    expect(submitted.statusCode).toBe(200)
    const approved = await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${contentId}/approve-publication`, headers,
      payload: { expectedVersion: submitted.json().version },
    })
    expect(approved.statusCode).toBe(200)
    const published = await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${contentId}/publish`, headers,
      payload: { expectedVersion: approved.json().version, confirmed: true },
    })
    expect(published.statusCode).toBe(201)
    return { contentId, published: published.json() }
  }

  it('rejects publishing a draft before review and approval', async () => {
    const center = await prisma.center.create({ data: { slug: 'state-machine-center', name: '状态机中心' } })
    const owner = await createLoginAccount(prisma, 'content-owner', {
      adminLevel: 'OWNER',
      studentId: '2026005101',
    })
    const ownerHeaders = await login(owner.username)
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/content',
      headers: ownerHeaders,
      payload: {
        centerId: center.id,
        kind: 'article',
        slug: 'state-machine-article',
        title: '状态机文章',
        summary: '用于验证内容发布状态机。',
        blocks: [{ type: 'paragraph', text: '内容正文' }],
      },
    })
    expect(created.statusCode).toBe(201)

    const published = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/content/${created.json().id}/publish`,
      headers: ownerHeaders,
      payload: { expectedVersion: created.json().version, confirmed: true },
    })

    expect(published.statusCode).toBe(422)
    expect(published.json()).toMatchObject({ code: 'PORTAL_CONTENT_INVALID_TRANSITION' })
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/content/state-machine-article' })).statusCode).toBe(404)
  })

  it('rejects republishing a persisted legacy image URL instead of promoting it into a public snapshot', async () => {
    const center = await prisma.center.create({ data: { slug: 'legacy-image-publish', name: 'Legacy image center' } })
    const owner = await createLoginAccount(prisma, 'legacy-image-owner', { adminLevel: 'OWNER', studentId: '2026005199' })
    const headers = await login(owner.username)
    const document = await prisma.contentDocument.create({
      data: {
        centerId: center.id, slug: 'legacy-image-republish', kind: 'ARTICLE', status: 'PENDING_PUBLICATION',
        createdByAccountId: owner.id,
      },
    })
    const revision = await prisma.contentRevision.create({
      data: {
        documentId: document.id, revisionNumber: 1, title: 'Legacy image draft', createdByAccountId: owner.id,
        blocks: [{ type: 'image', url: 'https://attacker.example/draft.jpg', alt: 'Unowned URL' }],
      },
    })
    await prisma.contentDocument.update({ where: { id: document.id }, data: { workingRevisionId: revision.id } })

    const response = await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${document.id}/publish`, headers,
      payload: { expectedVersion: document.version, confirmed: true },
    })

    expect(response.statusCode).toBe(422)
    expect(response.json().code).toBe('MEDIA_ATTACHMENT_REQUIRED')
    expect(await prisma.contentRevision.findUniqueOrThrow({ where: { id: revision.id } })).toMatchObject({ publishedBlocks: null })
    expect((await prisma.contentDocument.findUniqueOrThrow({ where: { id: document.id } })).publishedRevisionId).toBeNull()
  })

  it('enforces owner workflow actions and keeps public reads pinned to the selected safe revision', async () => {
    const center = await prisma.center.create({ data: { slug: 'content-center', name: '内容中心' } })
    const admin = await createLoginAccount(prisma, 'content-admin', {
      adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '2026005102',
    })
    const owner = await createLoginAccount(prisma, 'content-workflow-owner', {
      adminLevel: 'OWNER', studentId: '2026005103',
    })
    const adminHeaders = await login(admin.username)
    const ownerHeaders = await login(owner.username)
    const created = await app.inject({
      method: 'POST', url: '/api/v1/admin/content', headers: adminHeaders,
      payload: {
        centerId: center.id,
        kind: 'article', slug: 'safe-public-article', title: '第一版标题',
        summary: '第一版摘要', blocks: [{ type: 'paragraph', text: '第一版正文' }],
        internalNote: '不得公开的内部备注',
      },
    })
    expect(created.statusCode).toBe(201)
    const contentId = created.json().id as string

    const updated = await app.inject({
      method: 'PATCH', url: `/api/v1/admin/content/${contentId}`, headers: adminHeaders,
      payload: {
        expectedVersion: created.json().version,
        title: '第一版正式标题', summary: '第一版正式摘要',
        blocks: [{ type: 'heading', level: 2, text: '公开小节' }, { type: 'paragraph', text: '第一版正文' }],
      },
    })
    expect(updated.statusCode).toBe(200)
    const submitted = await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${contentId}/submit-review`, headers: adminHeaders,
      payload: { expectedVersion: updated.json().version },
    })
    expect(submitted.statusCode).toBe(200)

    for (const attempt of [
      { action: 'return-draft', payload: { expectedVersion: submitted.json().version, reason: '需要调整' } },
      { action: 'approve-publication', payload: { expectedVersion: submitted.json().version } },
      { action: 'publish', payload: { expectedVersion: submitted.json().version, confirmed: true } },
      { action: 'offline', payload: { expectedVersion: submitted.json().version, reason: '撤下' } },
    ]) {
      const denied = await app.inject({
        method: 'POST', url: `/api/v1/admin/content/${contentId}/${attempt.action}`,
        headers: adminHeaders, payload: attempt.payload,
      })
      expect(denied.statusCode).toBe(403)
      expect(denied.json().code).toBe('PORTAL_CONTENT_PERMISSION_REQUIRED')
    }

    const returned = await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${contentId}/return-draft`, headers: ownerHeaders,
      payload: { expectedVersion: submitted.json().version, reason: '补充来源说明' },
    })
    expect(returned.statusCode).toBe(200)
    expect(returned.json()).toMatchObject({ status: 'draft', rejectionReason: '补充来源说明' })
    const resubmitted = await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${contentId}/submit-review`, headers: adminHeaders,
      payload: { expectedVersion: returned.json().version },
    })
    const approved = await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${contentId}/approve-publication`, headers: ownerHeaders,
      payload: { expectedVersion: resubmitted.json().version },
    })
    expect(approved.statusCode).toBe(200)
    expect(approved.json().status).toBe('pending_publication')
    const published = await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${contentId}/publish`, headers: ownerHeaders,
      payload: { expectedVersion: approved.json().version, confirmed: true },
    })
    expect(published.statusCode).toBe(201)

    const firstPublic = await app.inject({ method: 'GET', url: '/api/v1/public/content/safe-public-article' })
    expect(firstPublic.statusCode).toBe(200)
    expect(firstPublic.json()).toEqual({
      slug: 'safe-public-article', kind: 'article',
      title: '第一版正式标题', summary: '第一版正式摘要', tag: null, expiresAt: null,
      blocks: [{ type: 'heading', level: 2, text: '公开小节' }, { type: 'paragraph', text: '第一版正文' }],
      publishedAt: expect.any(String),
    })
    const publicJson = JSON.stringify(firstPublic.json())
    expect(publicJson).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i)
    for (const secret of [contentId, admin.id, owner.id, '不得公开的内部备注', '补充来源说明']) {
      expect(publicJson).not.toContain(secret)
    }

    const secondDraft = await app.inject({
      method: 'PATCH', url: `/api/v1/admin/content/${contentId}`, headers: adminHeaders,
      payload: {
        expectedVersion: published.json().version, title: '第二版标题', summary: '第二版摘要',
        blocks: [{ type: 'paragraph', text: '第二版仍在工作流中' }], internalNote: '第二版内部备注',
      },
    })
    expect(secondDraft.statusCode).toBe(200)
    expect(secondDraft.json()).toMatchObject({ status: 'draft', workingRevision: { revisionNumber: 3 } })
    const publicDuringEdit = await app.inject({ method: 'GET', url: '/api/v1/public/content/safe-public-article' })
    expect(publicDuringEdit.statusCode).toBe(200)
    expect(publicDuringEdit.json().title).toBe('第一版正式标题')
    expect(JSON.stringify(publicDuringEdit.json())).not.toContain('第二版')
  })

  it('binds ordinary administrators to their content center while owners retain global access', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'content-alpha', name: '内容甲中心' } })
    const beta = await prisma.center.create({ data: { slug: 'content-beta', name: '内容乙中心' } })
    const alphaAdmin = await createLoginAccount(prisma, 'content-alpha-admin', {
      adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '2026005110',
    })
    const betaAdmin = await createLoginAccount(prisma, 'content-beta-admin', {
      adminLevel: 'ADMIN', adminCenterId: beta.id, studentId: '2026005111',
    })
    const owner = await createLoginAccount(prisma, 'content-global-owner', {
      adminLevel: 'OWNER', studentId: '2026005112',
    })
    const alphaHeaders = await login(alphaAdmin.username)
    const betaHeaders = await login(betaAdmin.username)
    const ownerHeaders = await login(owner.username)

    const wrongCenterCreate = await app.inject({
      method: 'POST', url: '/api/v1/admin/content', headers: alphaHeaders,
      payload: {
        centerId: beta.id, kind: 'article', slug: 'wrong-center-create', title: '越权创建',
        summary: '不应创建', blocks: [{ type: 'paragraph', text: '不应持久化' }],
      },
    })
    expect(wrongCenterCreate.statusCode).toBe(403)
    expect(wrongCenterCreate.json().code).toBe('PORTAL_CONTENT_PERMISSION_REQUIRED')

    const created = await app.inject({
      method: 'POST', url: '/api/v1/admin/content', headers: alphaHeaders,
      payload: {
        centerId: alpha.id, kind: 'article', slug: 'alpha-scoped-content', title: '甲中心文章',
        summary: '甲中心摘要', blocks: [{ type: 'paragraph', text: '甲中心正文' }],
      },
    })
    expect(created.statusCode).toBe(201)
    expect(created.json().centerId).toBe(alpha.id)
    const contentId = created.json().id as string

    for (const request of [
      { method: 'GET' as const, url: `/api/v1/admin/content/${contentId}/preview` },
      {
        method: 'PATCH' as const, url: `/api/v1/admin/content/${contentId}`,
        payload: { expectedVersion: created.json().version, title: '乙中心越权修改' },
      },
      {
        method: 'POST' as const, url: `/api/v1/admin/content/${contentId}/submit-review`,
        payload: { expectedVersion: created.json().version },
      },
    ]) {
      const denied = await app.inject({ ...request, headers: betaHeaders })
      expect(denied.statusCode).toBe(403)
      expect(denied.json().code).toBe('PORTAL_CONTENT_PERMISSION_REQUIRED')
    }
    expect((await prisma.contentDocument.findUniqueOrThrow({ where: { id: contentId } })))
      .toMatchObject({ centerId: alpha.id, status: 'DRAFT', version: created.json().version })
    expect((await app.inject({
      method: 'GET', url: `/api/v1/admin/content/${contentId}/preview`, headers: ownerHeaders,
    })).statusCode).toBe(200)
    expect((await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${contentId}/submit-review`, headers: ownerHeaders,
      payload: { expectedVersion: created.json().version },
    })).statusCode).toBe(200)
  })

  it('rejects script iframe and arbitrary HTML in structured block text', async () => {
    const center = await prisma.center.create({ data: { slug: 'content-html', name: '内容安全中心' } })
    const owner = await createLoginAccount(prisma, 'content-html-owner', {
      adminLevel: 'OWNER', studentId: '2026005113',
    })
    const headers = await login(owner.username)
    const attacks = [
      '<script>alert(1)</script>',
      '<iframe src="https://evil.example"></iframe>',
      '<strong>伪装正文</strong>',
    ]

    for (const [index, text] of attacks.entries()) {
      const response = await app.inject({
        method: 'POST', url: '/api/v1/admin/content', headers,
        payload: {
          centerId: center.id, kind: 'article', slug: `unsafe-block-${index}`, title: '恶意块',
          summary: '应被拒绝', blocks: [{ type: 'paragraph', text }],
        },
      })
      expect(response.statusCode).toBe(400)
      expect(response.json().code).toBe('VALIDATION_FAILED')
    }
    expect(await prisma.contentDocument.count()).toBe(0)
  })

  it('returns a stable version conflict for concurrent same-version draft updates', async () => {
    const center = await prisma.center.create({ data: { slug: 'content-update-race', name: '内容并发中心' } })
    const owner = await createLoginAccount(prisma, 'content-update-race-owner', {
      adminLevel: 'OWNER', studentId: '2026005114',
    })
    const headers = await login(owner.username)
    const created = await app.inject({
      method: 'POST', url: '/api/v1/admin/content', headers,
      payload: {
        centerId: center.id, kind: 'notice', slug: 'concurrent-draft-update', title: '并发草稿',
        summary: '初始摘要', blocks: [{ type: 'paragraph', text: '初始正文' }],
      },
    })
    expect(created.statusCode).toBe(201)
    const payloads = [
      { expectedVersion: created.json().version, title: '并发版本甲' },
      { expectedVersion: created.json().version, title: '并发版本乙' },
    ]

    const responses = await Promise.all(payloads.map((payload) => app.inject({
      method: 'PATCH', url: `/api/v1/admin/content/${created.json().id}`, headers, payload,
    })))

    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409])
    expect(responses.find((response) => response.statusCode === 409)?.json().code)
      .toBe('PORTAL_CONTENT_VERSION_CONFLICT')
    expect(await prisma.contentRevision.count({ where: { documentId: created.json().id } })).toBe(2)
    expect(await prisma.auditEvent.count({ where: { action: 'content.draft.updated' } })).toBe(1)
  })

  it('publishes typed OpenAPI schemas for every content success response', async () => {
    const document = (await app.inject({ method: 'GET', url: '/api/docs-json' })).json()
    const responses = [
      ['post', '/api/v1/admin/content', '201', 'AdminContentResponseDto'],
      ['patch', '/api/v1/admin/content/{contentId}', '200', 'AdminContentResponseDto'],
      ['get', '/api/v1/admin/content/{contentId}/preview', '200', 'AdminContentResponseDto'],
      ['post', '/api/v1/admin/content/{contentId}/submit-review', '200', 'AdminContentResponseDto'],
      ['post', '/api/v1/admin/content/{contentId}/return-draft', '200', 'AdminContentResponseDto'],
      ['post', '/api/v1/admin/content/{contentId}/approve-publication', '200', 'AdminContentResponseDto'],
      ['post', '/api/v1/admin/content/{contentId}/publish', '201', 'AdminContentResponseDto'],
      ['post', '/api/v1/admin/content/{contentId}/offline', '200', 'AdminContentResponseDto'],
      ['get', '/api/v1/public/content', '200', 'PublicContentListResponseDto'],
      ['get', '/api/v1/public/content/{slug}', '200', 'PublicContentResponseDto'],
    ] as const

    for (const [method, path, status, schema] of responses) {
      expect(document.paths[path][method].responses[status].content['application/json'].schema)
        .toEqual({ $ref: `#/components/schemas/${schema}` })
    }
    expect(document.components.schemas.AdminContentResponseDto.required)
      .toEqual(expect.arrayContaining(['id', 'centerId', 'slug', 'kind', 'status', 'version', 'workingRevision']))
    expect(document.components.schemas.PublicContentResponseDto.required)
      .toEqual(expect.arrayContaining(['slug', 'kind', 'title', 'summary', 'tag', 'expiresAt', 'blocks', 'publishedAt']))
    expect(document.components.schemas.PublicContentResponseDto.properties.publicId).toBeUndefined()
    expect(document.components.schemas.PublicContentListResponseDto.properties.items).toEqual({
      type: 'array', items: { $ref: '#/components/schemas/PublicContentResponseDto' },
    })
    expect(document.components.schemas.ContentImageBlockResponseDto.required)
      .toEqual(expect.arrayContaining(['type', 'url', 'alt']))
    expect(document.components.schemas.ContentImageBlockResponseDto.required).not.toContain('caption')
  })

  it('rejects missing and stale optimistic versions without changing revisions or audit history', async () => {
    const center = await prisma.center.create({ data: { slug: 'content-version', name: '内容版本中心' } })
    const owner = await createLoginAccount(prisma, 'content-version-owner', {
      adminLevel: 'OWNER', studentId: '2026005104',
    })
    const headers = await login(owner.username)
    const created = await app.inject({
      method: 'POST', url: '/api/v1/admin/content', headers,
      payload: {
        centerId: center.id, kind: 'notice', slug: 'versioned-notice', title: '版本公告', summary: '原始摘要',
        blocks: [{ type: 'paragraph', text: '原始正文' }],
      },
    })
    expect(created.statusCode).toBe(201)
    const before = {
      document: await prisma.contentDocument.findUniqueOrThrow({ where: { id: created.json().id } }),
      revisions: await prisma.contentRevision.count(),
      audits: await prisma.auditEvent.count(),
    }

    for (const payload of [{ title: '缺失版本' }, { expectedVersion: 99, title: '过期版本' }]) {
      const response = await app.inject({
        method: 'PATCH', url: `/api/v1/admin/content/${created.json().id}`, headers, payload,
      })
      expect(response.statusCode).toBe(409)
      expect(response.json().code).toBe('PORTAL_CONTENT_VERSION_CONFLICT')
    }

    const after = await prisma.contentDocument.findUniqueOrThrow({ where: { id: created.json().id } })
    expect(after).toEqual(before.document)
    expect(await prisma.contentRevision.count()).toBe(before.revisions)
    expect(await prisma.auditEvent.count()).toBe(before.audits)
  })

  it('allows only one concurrent publish for the same expected version', async () => {
    const center = await prisma.center.create({ data: { slug: 'content-publish-race', name: '内容发布中心' } })
    const owner = await createLoginAccount(prisma, 'content-concurrency-owner', {
      adminLevel: 'OWNER', studentId: '2026005105',
    })
    const headers = await login(owner.username)
    const created = await app.inject({
      method: 'POST', url: '/api/v1/admin/content', headers,
      payload: {
        centerId: center.id, kind: 'article', slug: 'concurrent-publish', title: '并发发布', summary: '并发摘要',
        blocks: [{ type: 'paragraph', text: '并发正文' }],
      },
    })
    const submitted = await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${created.json().id}/submit-review`, headers,
      payload: { expectedVersion: created.json().version },
    })
    const approved = await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${created.json().id}/approve-publication`, headers,
      payload: { expectedVersion: submitted.json().version },
    })
    const payload = { expectedVersion: approved.json().version, confirmed: true }

    const responses = await Promise.all([
      app.inject({ method: 'POST', url: `/api/v1/admin/content/${created.json().id}/publish`, headers, payload }),
      app.inject({ method: 'POST', url: `/api/v1/admin/content/${created.json().id}/publish`, headers, payload }),
    ])

    expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409])
    expect(responses.find((response) => response.statusCode === 409)?.json().code)
      .toBe('PORTAL_CONTENT_VERSION_CONFLICT')
    expect(await prisma.auditEvent.count({ where: { action: 'content.published' } })).toBe(1)
    expect((await prisma.contentDocument.findUniqueOrThrow({
      where: { id: created.json().id }, select: { version: true },
    })).version).toBe(approved.json().version + 1)
  })

  it('lists only live published content and writes the offline reason atomically', async () => {
    const center = await prisma.center.create({ data: { slug: 'content-list', name: '内容列表中心' } })
    const owner = await createLoginAccount(prisma, 'content-list-owner', {
      adminLevel: 'OWNER', studentId: '2026005106',
    })
    const headers = await login(owner.username)
    const live = await createAndPublish(headers, {
      centerId: center.id, kind: 'flash', slug: 'live-flash', title: '仍有效的快讯', tag: '更新',
      internalTarget: '/internal/live', expiresAt: '2040-01-01T00:00:00.000Z', blocks: [],
      internalNote: '仅内部可见',
    })
    await createAndPublish(headers, {
      centerId: center.id, kind: 'flash', slug: 'expired-flash', title: '已过期的快讯', tag: '旧闻',
      internalTarget: '/internal/expired', expiresAt: '2000-01-01T00:00:00.000Z', blocks: [],
    })

    const beforeOffline = await app.inject({ method: 'GET', url: '/api/v1/public/content' })
    expect(beforeOffline.statusCode).toBe(200)
    expect(beforeOffline.json()).toEqual({
      items: [{
        slug: 'live-flash', kind: 'flash', title: '仍有效的快讯',
        summary: null, tag: '更新', expiresAt: '2040-01-01T00:00:00.000Z', blocks: [],
        publishedAt: expect.any(String),
      }],
    })
    expect(JSON.stringify(beforeOffline.json())).not.toContain('/internal/live')
    expect(JSON.stringify(beforeOffline.json())).not.toContain('仅内部可见')
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/content/live-flash' })).statusCode).toBe(404)

    const offline = await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${live.contentId}/offline`, headers,
      payload: { expectedVersion: live.published.version, reason: '时效结束' },
    })
    expect(offline.statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/content' })).json()).toEqual({ items: [] })
    expect(await prisma.auditEvent.findFirst({
      where: { action: 'content.offline', targetId: live.contentId },
      select: { reason: true, requestId: true },
    })).toEqual({ reason: '时效结束', requestId: 'content-content-list-owner' })
  })

  it('rolls back an offline mutation when audit persistence fails', async () => {
    const center = await prisma.center.create({ data: { slug: 'content-rollback', name: '内容回滚中心' } })
    const owner = await createLoginAccount(prisma, 'content-rollback-owner', {
      adminLevel: 'OWNER', studentId: '2026005107',
    })
    const headers = await login(owner.username)
    const item = await createAndPublish(headers, {
      centerId: center.id, kind: 'notice', slug: 'rollback-notice', title: '回滚公告', summary: '回滚摘要',
      blocks: [{ type: 'paragraph', text: '回滚正文' }],
    })
    const auditsBefore = await prisma.auditEvent.count()
    const auditFailure = vi.spyOn(app.get(AuditService), 'record')
      .mockRejectedValueOnce(new Error('injected content audit failure'))

    try {
      const response = await app.inject({
        method: 'POST', url: `/api/v1/admin/content/${item.contentId}/offline`, headers,
        payload: { expectedVersion: item.published.version, reason: '不应持久化' },
      })

      expect(response.statusCode).toBe(500)
      expect(await prisma.contentDocument.findUniqueOrThrow({
        where: { id: item.contentId },
        select: { status: true, version: true, offlineReason: true },
      })).toEqual({ status: 'PUBLISHED', version: item.published.version, offlineReason: null })
      expect(await prisma.auditEvent.count()).toBe(auditsBefore)
      expect((await app.inject({ method: 'GET', url: '/api/v1/public/content/rollback-notice' })).statusCode).toBe(200)
    } finally {
      auditFailure.mockRestore()
    }
  })
})
