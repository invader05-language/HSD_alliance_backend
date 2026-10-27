import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
import { AuditService } from '../src/audit/audit.service'
import { RECRUITMENT_AUTOMATION_ACTOR_ID } from '../src/content/content.service'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { assertOpaqueRequestId } from './helpers/request-id'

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

  it('lets the alliance owner publish their own draft directly without self-review', async () => {
    const center = await prisma.center.create({ data: { slug: 'content-direct-publish', name: '直发中心' } })
    const owner = await createLoginAccount(prisma, 'content-direct-publish-owner', {
      adminLevel: 'OWNER',
      studentId: '2026005110',
    })
    const headers = await login(owner.username)
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/content',
      headers,
      payload: {
        centerId: center.id,
        kind: 'article',
        title: '负责人直发内容',
        summary: '负责人创建并直接发布。',
        blocks: [{ type: 'paragraph', text: '正文内容' }],
      },
    })

    expect(created.statusCode).toBe(201)
    expect(created.json().slug).toMatch(/^content-[a-z0-9-]+$/)

    const published = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/content/${created.json().id}/publish-direct`,
      headers,
      payload: { expectedVersion: created.json().version, confirmed: true },
    })

    expect(published.statusCode).toBe(201)
    expect(published.json()).toMatchObject({ status: 'published', slug: created.json().slug })
    expect((await app.inject({ method: 'GET', url: `/api/v1/public/content/${created.json().slug}` })).statusCode).toBe(200)
  })

  it('keeps flash content readable as a public detail and accepts optional body content', async () => {
    const center = await prisma.center.create({ data: { slug: 'content-flash-detail', name: '快讯详情中心' } })
    const owner = await createLoginAccount(prisma, 'content-flash-detail-owner', {
      adminLevel: 'OWNER',
      studentId: '2026005111',
    })
    const headers = await login(owner.username)
    const item = await createAndPublish(headers, {
      centerId: center.id,
      kind: 'flash',
      slug: 'flash-detail',
      title: '可打开的快讯',
      summary: '快讯正文摘要。',
      tag: '公告',
      internalTarget: '/updates/flash-detail',
      blocks: [{ type: 'paragraph', text: '快讯正文内容。' }],
    })

    const detail = await app.inject({ method: 'GET', url: '/api/v1/public/content/flash-detail' })
    expect(detail.statusCode).toBe(200)
    expect(detail.json()).toMatchObject({
      kind: 'flash',
      title: '可打开的快讯',
      summary: '快讯正文摘要。',
      tag: '公告',
      blocks: [{ type: 'paragraph', text: '快讯正文内容。' }],
    })
    expect(item.published.status).toBe('published')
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

    for (const request of [{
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

  it('lists and reads scoped admin content with stable pagination and layered fields without CSRF', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'content-read-alpha', name: '内容读取甲中心' } })
    const beta = await prisma.center.create({ data: { slug: 'content-read-beta', name: '内容读取乙中心' } })
    const alphaAdmin = await createLoginAccount(prisma, 'content-read-alpha-admin', {
      adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '2026005120',
    })
    const betaAdmin = await createLoginAccount(prisma, 'content-read-beta-admin', {
      adminLevel: 'ADMIN', adminCenterId: beta.id, studentId: '2026005121',
    })
    const owner = await createLoginAccount(prisma, 'content-read-owner', {
      adminLevel: 'OWNER', studentId: '2026005122',
    })
    const alphaHeaders = await login(alphaAdmin.username)
    const betaHeaders = await login(betaAdmin.username)
    const ownerHeaders = await login(owner.username)

    const alphaPublished = await createAndPublish(ownerHeaders, {
      centerId: alpha.id, kind: 'article', slug: 'alpha-published-article', title: '甲中心正式文章',
      summary: '甲中心可检索摘要', blocks: [{ type: 'paragraph', text: '授权管理正文' }],
      internalNote: '仅详情可见的内部备注',
    })
    const betaDraft = await app.inject({
      method: 'POST', url: '/api/v1/admin/content', headers: betaHeaders,
      payload: {
        centerId: beta.id, kind: 'notice', slug: 'beta-draft-notice', title: '乙中心草稿公告',
        summary: '乙中心摘要', blocks: [{ type: 'paragraph', text: '乙中心正文' }],
      },
    })
    expect(betaDraft.statusCode, betaDraft.body).toBe(201)

    const systemDocument = await prisma.contentDocument.create({
      data: {
        centerId: null, slug: 'system-global-flash', kind: 'FLASH',
        createdByAccountId: RECRUITMENT_AUTOMATION_ACTOR_ID,
      },
    })
    const systemRevision = await prisma.contentRevision.create({
      data: {
        documentId: systemDocument.id, revisionNumber: 1, title: '系统全局快讯', tag: '系统',
        internalTarget: '/internal/system', blocks: [{ type: 'paragraph', text: '系统全局快讯' }], internalNote: '系统内部说明',
        createdByAccountId: RECRUITMENT_AUTOMATION_ACTOR_ID,
      },
    })
    await prisma.contentDocument.update({
      where: { id: systemDocument.id }, data: { workingRevisionId: systemRevision.id },
    })
    const tiedUpdatedAt = new Date('2035-01-02T03:04:05.000Z')
    await prisma.contentDocument.updateMany({ data: { updatedAt: tiedUpdatedAt } })

    const alphaList = await app.inject({
      method: 'GET', url: '/api/v1/admin/content', headers: { cookie: alphaHeaders.cookie },
    })
    expect(alphaList.statusCode, alphaList.body).toBe(200)
    expect(alphaList.json()).toMatchObject({ page: 1, pageSize: 20, total: 1 })
    expect(alphaList.json().items).toEqual([expect.objectContaining({
      id: alphaPublished.contentId, centerId: alpha.id, slug: 'alpha-published-article',
      kind: 'article', status: 'published', version: alphaPublished.published.version,
      workingRevisionNumber: 1, title: '甲中心正式文章', summary: '甲中心可检索摘要',
      createdBy: {
        type: 'account', accountId: owner.id, username: owner.username, displayName: owner.person.name,
      },
      createdAt: expect.any(String), updatedAt: tiedUpdatedAt.toISOString(), publishedAt: expect.any(String), offlineAt: null,
    })])
    expect(alphaList.json().items[0]).not.toHaveProperty('workingRevision')
    expect(alphaList.json().items[0]).not.toHaveProperty('blocks')
    expect(alphaList.json().items[0]).not.toHaveProperty('internalNote')

    const alphaDetail = await app.inject({
      method: 'GET', url: `/api/v1/admin/content/${alphaPublished.contentId}`,
      headers: { cookie: alphaHeaders.cookie },
    })
    expect(alphaDetail.statusCode, alphaDetail.body).toBe(200)
    expect(alphaDetail.json()).toMatchObject({
      id: alphaPublished.contentId, version: alphaPublished.published.version,
      publishedRevisionNumber: 1,
      createdBy: {
        type: 'account', accountId: owner.id, username: owner.username, displayName: owner.person.name,
      },
      createdAt: expect.any(String), updatedAt: tiedUpdatedAt.toISOString(),
      workingRevision: {
        revisionNumber: 1, blocks: [{ type: 'paragraph', text: '授权管理正文' }],
        internalNote: '仅详情可见的内部备注',
      },
    })

    const ownerList = await app.inject({
      method: 'GET', url: '/api/v1/admin/content?page=1&pageSize=2', headers: { cookie: ownerHeaders.cookie },
    })
    expect(ownerList.statusCode, ownerList.body).toBe(200)
    expect(ownerList.json()).toMatchObject({ page: 1, pageSize: 2, total: 3 })
    expect(ownerList.json().items.map((item: { id: string }) => item.id)).toEqual(
      [alphaPublished.contentId, betaDraft.json().id, systemDocument.id].sort().slice(0, 2),
    )
    const ownerSecondPage = await app.inject({
      method: 'GET', url: '/api/v1/admin/content?page=2&pageSize=2', headers: { cookie: ownerHeaders.cookie },
    })
    expect(ownerSecondPage.statusCode).toBe(200)
    expect(ownerSecondPage.json().items).toHaveLength(1)

    const systemFilter = await app.inject({
      method: 'GET', url: '/api/v1/admin/content?q=global&status=draft&kind=flash',
      headers: { cookie: ownerHeaders.cookie },
    })
    expect(systemFilter.statusCode, systemFilter.body).toBe(200)
    expect(systemFilter.json().items).toEqual([expect.objectContaining({
      id: systemDocument.id,
      createdBy: { type: 'system', accountId: null, username: null, displayName: 'System' },
    })])
    const centerFilter = await app.inject({
      method: 'GET', url: `/api/v1/admin/content?centerId=${beta.id}`,
      headers: { cookie: ownerHeaders.cookie },
    })
    expect(centerFilter.statusCode).toBe(200)
    expect(centerFilter.json().items.map((item: { id: string }) => item.id)).toEqual([betaDraft.json().id])
    expect((await app.inject({
      method: 'GET', url: '/api/v1/admin/content?page=999', headers: { cookie: ownerHeaders.cookie },
    })).json()).toMatchObject({ total: 3, items: [] })

    for (const denied of [
      await app.inject({ method: 'GET', url: `/api/v1/admin/content?centerId=${beta.id}`, headers: { cookie: alphaHeaders.cookie } }),
      await app.inject({ method: 'GET', url: `/api/v1/admin/content/${betaDraft.json().id}`, headers: { cookie: alphaHeaders.cookie } }),
      await app.inject({ method: 'GET', url: `/api/v1/admin/content/${systemDocument.id}`, headers: { cookie: alphaHeaders.cookie } }),
    ]) {
      expect(denied.statusCode, denied.body).toBe(403)
      expect(denied.json().code).toBe('PORTAL_CONTENT_PERMISSION_REQUIRED')
    }
  })

  it('guards admin content list and detail across every role and validates list queries', async () => {
    const center = await prisma.center.create({ data: { slug: 'content-read-auth', name: '内容读取鉴权中心' } })
    const member = await createLoginAccount(prisma, 'content-read-member', {
      adminLevel: 'MEMBER', studentId: '2026005123',
    })
    const unscopedAdmin = await createLoginAccount(prisma, 'content-read-unscoped-admin', {
      adminLevel: 'ADMIN', studentId: '2026005124',
    })
    const owner = await createLoginAccount(prisma, 'content-read-validation-owner', {
      adminLevel: 'OWNER', studentId: '2026005125',
    })
    const scopedAdmin = await createLoginAccount(prisma, 'content-read-scoped-admin', {
      adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '2026005126',
    })
    const memberHeaders = await login(member.username)
    const unscopedHeaders = await login(unscopedAdmin.username)
    const ownerHeaders = await login(owner.username)
    const scopedHeaders = await login(scopedAdmin.username)

    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/content' })).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/content', headers: { cookie: memberHeaders.cookie } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/content', headers: { cookie: unscopedHeaders.cookie } })).statusCode).toBe(403)

    const created = await app.inject({
      method: 'POST', url: '/api/v1/admin/content', headers: ownerHeaders,
      payload: {
        centerId: center.id, kind: 'article', slug: 'content-detail-role-matrix',
        title: '详情角色矩阵', summary: '详情角色矩阵摘要',
        blocks: [{ type: 'paragraph', text: '详情角色矩阵正文' }],
      },
    })
    expect(created.statusCode, created.body).toBe(201)
    const detailUrl = `/api/v1/admin/content/${created.json().id}`
    const detailRoleMatrix = [
      { role: 'anonymous', headers: undefined, expected: 401 },
      { role: 'member', headers: { cookie: memberHeaders.cookie }, expected: 403 },
      { role: 'unscoped ADMIN', headers: { cookie: unscopedHeaders.cookie }, expected: 403 },
      { role: 'scoped ADMIN', headers: { cookie: scopedHeaders.cookie }, expected: 200 },
      { role: 'OWNER', headers: { cookie: ownerHeaders.cookie }, expected: 200 },
    ]
    for (const row of detailRoleMatrix) {
      const response = await app.inject({ method: 'GET', url: detailUrl, headers: row.headers })
      expect(response.statusCode, `${row.role}: ${response.body}`).toBe(row.expected)
    }

    for (const query of [
      'page=0', 'pageSize=101', `q=${'x'.repeat(101)}`, 'status=unknown', 'kind=video', 'centerId=not-a-uuid',
    ]) {
      const response = await app.inject({
        method: 'GET', url: `/api/v1/admin/content?${query}`, headers: { cookie: ownerHeaders.cookie },
      })
      expect(response.statusCode, `${query}: ${response.body}`).toBe(400)
    }
    expect(center.id).toEqual(expect.any(String))
  })

  it('publishes typed OpenAPI schemas for every content success response', async () => {
    const document = (await app.inject({ method: 'GET', url: '/api/docs-json' })).json()
    const responses = [
      ['get', '/api/v1/admin/content', '200', 'AdminContentListResponseDto'],
      ['post', '/api/v1/admin/content', '201', 'AdminContentResponseDto'],
      ['patch', '/api/v1/admin/content/{contentId}', '200', 'AdminContentResponseDto'],
      ['get', '/api/v1/admin/content/{contentId}', '200', 'AdminContentResponseDto'],
      ['post', '/api/v1/admin/content/{contentId}/submit-review', '200', 'AdminContentResponseDto'],
      ['post', '/api/v1/admin/content/{contentId}/return-draft', '200', 'AdminContentResponseDto'],
      ['post', '/api/v1/admin/content/{contentId}/approve-publication', '200', 'AdminContentResponseDto'],
      ['post', '/api/v1/admin/content/{contentId}/publish', '201', 'AdminContentResponseDto'],
      ['post', '/api/v1/admin/content/{contentId}/publish-direct', '201', 'AdminContentResponseDto'],
      ['post', '/api/v1/admin/content/{contentId}/offline', '200', 'AdminContentResponseDto'],
      ['get', '/api/v1/public/content', '200', 'PublicContentListResponseDto'],
      ['get', '/api/v1/public/content/{slug}', '200', 'PublicContentResponseDto'],
    ] as const

    for (const [method, path, status, schema] of responses) {
      expect(document.paths[path][method].responses[status].content['application/json'].schema)
        .toEqual({ $ref: `#/components/schemas/${schema}` })
    }
    expect(document.components.schemas.AdminContentResponseDto.required)
      .toEqual(expect.arrayContaining([
        'id', 'centerId', 'slug', 'kind', 'status', 'version', 'workingRevision',
        'createdBy', 'createdAt', 'updatedAt', 'publishedRevisionNumber',
      ]))
    expect(document.components.schemas.AdminContentSummaryResponseDto.required)
      .toEqual(expect.arrayContaining(['workingRevisionNumber', 'title', 'summary', 'createdBy']))
    expect(document.components.schemas.AdminContentSummaryResponseDto.properties.workingRevision).toBeUndefined()
    expect(document.components.schemas.AdminContentListResponseDto.properties.items).toEqual({
      type: 'array', items: { $ref: '#/components/schemas/AdminContentSummaryResponseDto' },
    })
    expect(document.paths['/api/v1/admin/content'].get.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'page', schema: expect.objectContaining({ type: 'integer' }) }),
      expect.objectContaining({ name: 'pageSize', schema: expect.objectContaining({ type: 'integer', maximum: 100 }) }),
      expect.objectContaining({ name: 'q', schema: expect.objectContaining({ maxLength: 100 }) }),
    ]))
    for (const field of ['page', 'pageSize', 'total']) {
      expect(document.components.schemas.AdminContentListResponseDto.properties[field].type).toBe('integer')
    }
    expect(document.components.schemas.PublicContentResponseDto.required)
      .toEqual(expect.arrayContaining(['slug', 'kind', 'title', 'summary', 'tag', 'expiresAt', 'blocks', 'publishedAt']))
    expect(document.components.schemas.PublicContentResponseDto.properties.publicId).toBeUndefined()
    expect(document.components.schemas.PublicContentListResponseDto.properties.items).toEqual({
      type: 'array', items: { $ref: '#/components/schemas/PublicContentResponseDto' },
    })
    expect(document.components.schemas.ContentImageBlockResponseDto.required)
      .toEqual(expect.arrayContaining(['type', 'url', 'alt']))
    expect(document.components.schemas.ContentImageBlockResponseDto.required).not.toContain('caption')
    expect(document.components.schemas.ContentImageBlockResponseDto.properties.thumbnailUrl)
      .toEqual(expect.objectContaining({ type: 'string' }))
    expect(document.components.schemas.ContentImageBlockResponseDto.required).not.toContain('thumbnailUrl')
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
      internalTarget: '/internal/live', expiresAt: '2040-01-01T00:00:00.000Z', blocks: [{ type: 'paragraph', text: '仍有效的快讯正文' }],
      internalNote: '仅内部可见',
    })
    await createAndPublish(headers, {
      centerId: center.id, kind: 'flash', slug: 'expired-flash', title: '已过期的快讯', tag: '旧闻',
      internalTarget: '/internal/expired', expiresAt: '2000-01-01T00:00:00.000Z', blocks: [{ type: 'paragraph', text: '已过期的快讯正文' }],
    })

    const beforeOffline = await app.inject({ method: 'GET', url: '/api/v1/public/content' })
    expect(beforeOffline.statusCode).toBe(200)
    expect(beforeOffline.json()).toEqual({
      items: [{
        slug: 'live-flash', kind: 'flash', title: '仍有效的快讯',
        summary: null, tag: '更新', expiresAt: '2040-01-01T00:00:00.000Z', blocks: [{ type: 'paragraph', text: '仍有效的快讯正文' }],
        publishedAt: expect.any(String),
      }],
    })
    expect(JSON.stringify(beforeOffline.json())).not.toContain('/internal/live')
    expect(JSON.stringify(beforeOffline.json())).not.toContain('仅内部可见')
    const flashDetail = await app.inject({ method: 'GET', url: '/api/v1/public/content/live-flash' })
    expect(flashDetail.statusCode).toBe(200)
    expect(flashDetail.json()).toMatchObject({ kind: 'flash', title: '仍有效的快讯', tag: '更新' })

    const offline = await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${live.contentId}/offline`, headers,
      payload: { expectedVersion: live.published.version, reason: '时效结束' },
    })
    expect(offline.statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/content' })).json()).toEqual({ items: [] })
    expect(await prisma.auditEvent.findFirst({
      where: { action: 'content.offline', targetId: live.contentId },
      select: { reason: true, requestId: true },
    })).toEqual({ reason: '时效结束', requestId: assertOpaqueRequestId(offline) })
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
