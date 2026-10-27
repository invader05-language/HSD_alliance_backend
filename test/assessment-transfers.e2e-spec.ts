import 'reflect-metadata'
import { createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
import { AuditService } from '../src/audit/audit.service'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'
import { groupCodeImage as png } from './helpers/assessment-group-code-image'

const testUrl = process.env.TEST_DATABASE_URL
if (!testUrl || !(new URL(testUrl).pathname === '/hsd_test' || new URL(testUrl).searchParams.get('schema') === 'hsd_test')) throw new Error('Isolated hsd_test database required')
process.env.DATABASE_URL = testUrl
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'
process.env.OBJECT_STORAGE_DRIVER = 'memory'
process.env.MEDIA_SCANNER_DRIVER = 'memory'

describe('Baize assessment transfer HTTP and persistence', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication
  beforeAll(async () => { await prisma.$connect(); app = await createApp(); await app.init(); await app.getHttpAdapter().getInstance().ready() })
  beforeEach(async () => resetDatabase(prisma))
  afterAll(async () => { await app?.close(); await prisma.$disconnect() })
  async function login(username: string) {
    const r = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password: 'safe-password' } })
    expect(r.statusCode).toBe(201)
    return { cookie: authCookies(r.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': r.json().csrfToken, 'x-request-id': `transfer-${username}` }
  }
  async function seed(slug = 'new-media') {
    const source = await prisma.center.create({ data: { slug, name: slug } })
    const baize = await prisma.center.create({ data: { slug: 'baize-development', name: 'Baize' } })
    const other = await prisma.center.create({ data: { slug: 'ordinary-target', name: 'Other' } })
    const owner = await createLoginAccount(prisma, 'transfer-owner', { adminLevel: 'OWNER' })
    const admin = await createLoginAccount(prisma, 'transfer-source-admin', { adminLevel: 'ADMIN', adminCenterId: source.id })
    const baizeAdmin = await createLoginAccount(prisma, 'transfer-baize-admin', { adminLevel: 'ADMIN', adminCenterId: baize.id })
    const candidate = await createLoginAccount(prisma, 'transfer-candidate')
    const outsider = await createLoginAccount(prisma, 'transfer-outsider')
    const batch = await prisma.recruitmentBatch.create({ data: { name: 'Transfer', lifecycleStatus: 'PUBLISHED', publishedAt: new Date(), startAt: new Date(Date.now() - 60000), endAt: new Date(Date.now() + 3600000), openCenters: { create: { centerId: source.id } } } })
    const application = await prisma.recruitmentApplication.create({ data: { batchId: batch.id, personId: candidate.person.id, contact: '13800000000', acceptsAdjustment: true, batchNameSnapshot: batch.name, batchVersionAtSubmission: 1, applicantProfileSnapshot: {}, centerConfigurationSnapshot: [], preferences: { create: { rank: 'FIRST', centerId: source.id, centerSnapshot: { id: source.id, slug, name: source.name } } } } })
    await prisma.recruitmentAssessmentBatch.create({ data: { batchId: batch.id } })
    const result = await prisma.recruitmentRoundResult.create({ data: { batchId: batch.id, applicationId: application.id, round: 1, outcome: 'FAILED', internalNote: 'original immutable failure', enteredByAccountId: owner.id } })
    const headers = await login(owner.username)
    return { source, baize, other, owner, admin, baizeAdmin, candidate, outsider, batch, application, result, headers,
      base: `/api/v1/admin/recruitment/batches/${batch.id}/assessments`,
      input: { targetCenterId: baize.id, baizeDirection: 'BACKEND_ARCHITECTURE', expectedCurrentRound: 1 } }
  }
  type Context = Awaited<ReturnType<typeof seed>>
  const transfer = (c: Context, payload: Record<string, unknown> = c.input, headers = c.headers) => app.inject({ method: 'POST', url: `${c.base}/${c.application.id}/assessment-transfers`, headers, payload })
  const list = (c: Context, headers = c.headers) => app.inject({ method: 'GET', url: c.base, headers })
  async function advance(c: Context) {
    const preview = await app.inject({ method: 'GET', url: `${c.base}/advance-preview`, headers: c.headers })
    expect(preview.statusCode).toBe(200)
    return app.inject({ method: 'POST', url: `${c.base}/advance`, headers: c.headers, payload: { expectedVersion: preview.json().assessmentVersion, confirmed: true, previewFingerprint: preview.json().previewFingerprint } })
  }
  async function close(c: Context) { await prisma.recruitmentBatch.update({ where: { id: c.batch.id }, data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED', closedAt: new Date() } }) }
  async function record(c: Context, round: number, outcome: 'PASSED' | 'FAILED') {
    return app.inject({ method: 'POST', url: `${c.base}/${c.application.id}/round-results`, headers: await login(c.baizeAdmin.username), payload: { expectedVersion: 1, round, outcome } })
  }
  async function bindCode(c: Context, round: number, centerId = c.baize.id) {
    const headers = centerId === c.baize.id ? await login(c.baizeAdmin.username) : c.headers
    const url = `/api/v1/admin/recruitment/batches/${c.batch.id}/centers/${centerId}/assessment-rounds/${round}/group-code`
    const intent = await app.inject({ method: 'POST', url: `${url}/uploads`, headers, payload: { expectedVersion: 0, fileName: 'transfer.png', kind: 'image', mimeType: 'image/png', byteSize: png.length, checksumSha256: createHash('sha256').update(png).digest('hex') } })
    expect(intent.statusCode, intent.body).toBe(201)
    const completed = await app.inject({ method: 'POST', url: `/api/v1/admin/uploads/${intent.json().id}/complete`, headers, payload: { expectedVersion: 1, parts: [{ partNumber: 1, etag: 'test' }], testContentBase64: png.toString('base64') } })
    expect(completed.statusCode, completed.body).toBe(200)
    const bound = await app.inject({ method: 'PUT', url, headers, payload: { expectedVersion: 0, uploadId: intent.json().id } })
    expect(bound.statusCode, bound.body).toBe(200)
    return `/api/v1/recruitment/results/me/group-codes/${bound.json().id}/image?version=${bound.json().version}`
  }

  it.each(['new-media', 'tuowei-planning', 'talent-development'])('transfers %s FIRST failure without needing a Baize preference or rewriting original facts', async slug => {
    const c = await seed(slug)
    const before = await prisma.recruitmentApplication.findUniqueOrThrow({ where: { id: c.application.id }, include: { preferences: true, roundResults: true } })
    const response = await transfer(c)
    expect(response.statusCode, response.body).toBe(201)
    expect(response.json()).toMatchObject({ version: 2, transfer: { entryRound: 2, baizeDirection: 'BACKEND_ARCHITECTURE', fromCenter: { id: c.source.id }, toCenter: { id: c.baize.id } } })
    const after = await prisma.recruitmentApplication.findUniqueOrThrow({ where: { id: c.application.id }, include: { preferences: true, roundResults: true } })
    expect(after).toEqual(before)
    expect(await prisma.centerMembership.count()).toBe(0)
    expect(await prisma.recruitmentFinalResult.count()).toBe(0)
    const detail = (await list(c)).json()
    expect(detail).toMatchObject({ capabilities: { assessmentTransfers: true }, pending: 0, adjustmentPending: 0 })
    expect(detail.items).toHaveLength(1)
    expect(detail.items[0]).toMatchObject({ assessmentCenter: { id: c.baize.id }, entryRound: 2, baizeDirection: null, transfer: { baizeDirection: 'BACKEND_ARCHITECTURE' } })
    expect((await transfer(c)).statusCode).toBe(409)
  })

  it('makes transfer targets opt-in and keeps the default legacy catalog ordinary', async () => {
    const c = await seed()
    const old = await app.inject({ method: 'GET', url: `${c.base}/adjustment-targets`, headers: c.headers })
    expect(old.json().items.every((i: { slug: string }) => i.slug !== 'baize-development')).toBe(true)
    const modern = await app.inject({ method: 'GET', url: `${c.base}/adjustment-targets?includeAssessmentTransfers=true`, headers: c.headers })
    expect(modern.json()).toMatchObject({ capabilities: { assessmentTransfers: true } })
    expect(modern.json().items.find((i: { id: string }) => i.id === c.baize.id)).toMatchObject({ action: 'TRANSFER_TO_ASSESSMENT', available: true, blockReason: null })
  })

  it('returns the latest member result context from a closed batch with an ordinary adjustment route', async () => {
    const c = await seed()
    await close(c)
    const decision = await app.inject({
      method: 'POST',
      url: `${c.base}/${c.application.id}/adjustment-decisions`,
      headers: c.headers,
      payload: { expectedVersion: 1, decision: 'ADMITTED', targetCenterId: c.other.id },
    })
    expect(decision.statusCode, decision.body).toBe(201)
    const member = await login(c.candidate.username)
    const context = await app.inject({ method: 'GET', url: '/api/v1/recruitment/results/me/context', headers: member })
    expect(context.statusCode, context.body).toBe(200)
    expect(context.json()).toMatchObject({
      batch: { id: c.batch.id, lifecycleStatus: 'CLOSED', assessmentStatus: 'ASSESSING' },
      application: { id: c.application.id, status: 'SUBMITTED', firstCenter: { id: c.source.id }, acceptsAdjustment: true },
      stages: [],
      adjustment: null,
      currentRouting: null,
      assessmentTransfer: null,
      finalResult: null,
    })
    expect(context.body).not.toContain('internalNote')
  })

  it('keeps ordinary admitted adjustment routing readable while its target QR is missing', async () => {
    const c = await seed()
    await close(c)
    expect((await app.inject({ method: 'POST', url: `${c.base}/${c.application.id}/adjustment-decisions`, headers: c.headers,
      payload: { expectedVersion: 1, decision: 'ADMITTED', targetCenterId: c.other.id } })).statusCode).toBe(201)
    const preview = await app.inject({ method: 'GET', url: `${c.base}/advance-preview`, headers: c.headers })
    expect(preview.json()).toMatchObject({ canPublish: true })
    expect((await advance(c)).json()).toMatchObject({ status: 'READY_TO_PUBLISH' })
  })

  it('projects an ordinary adjustment and ready target QR after the closed-batch round is published', async () => {
    const c = await seed()
    await prisma.recruitmentBatchOpenCenter.create({ data: { batchId: c.batch.id, centerId: c.other.id } })
    await close(c)
    expect((await app.inject({ method: 'POST', url: `${c.base}/${c.application.id}/adjustment-decisions`, headers: c.headers,
      payload: { expectedVersion: 1, decision: 'ADMITTED', targetCenterId: c.other.id } })).statusCode).toBe(201)
    const targetQr = await bindCode(c, 1, c.other.id)
    const member = await login(c.candidate.username)
    const outsider = await login(c.outsider.username)
    const hidden = await app.inject({ method: 'GET', url: '/api/v1/recruitment/results/me/context', headers: member })
    expect(hidden.json()).toMatchObject({ adjustment: null, currentRouting: null, stages: [] })
    expect((await app.inject({ method: 'GET', url: targetQr, headers: member })).statusCode).toBe(404)
    const advanced = await advance(c)
    expect(advanced.json()).toMatchObject({ status: 'READY_TO_PUBLISH' })
    const context = await app.inject({ method: 'GET', url: '/api/v1/recruitment/results/me/context', headers: member })
    expect(context.statusCode, context.body).toBe(200)
    expect(context.json()).toMatchObject({
      adjustment: { decision: 'ADMITTED', targetCenter: { id: c.other.id }, finalPublished: false },
      currentRouting: { type: 'ADJUSTED', center: { id: c.other.id }, round: 1, groupCode: { status: 'READY', imageUrl: targetQr } },
      stages: [{ round: 1, outcome: 'FAILED', center: { id: c.source.id } }],
      finalResult: null,
    })
    const image = await app.inject({ method: 'GET', url: targetQr, headers: member })
    expect(image.statusCode).toBe(200)
    expect(image.rawPayload).toEqual(png)
    expect((await app.inject({ method: 'GET', url: targetQr, headers: outsider })).statusCode).toBe(404)
  })

  it('projects a closed-batch Baize transfer with only the published round-one join QR configured', async () => {
    const c = await seed()
    expect((await transfer(c)).statusCode).toBe(201)
    await close(c)
    const entryQr = await bindCode(c, 1)
    const member = await login(c.candidate.username)
    const outsider = await login(c.outsider.username)
    const context = () => app.inject({ method: 'GET', url: '/api/v1/recruitment/results/me/context', headers: member })
    expect((await context()).json()).toMatchObject({ assessmentTransfer: null, currentRouting: null, stages: [] })
    expect((await app.inject({ method: 'GET', url: entryQr, headers: member })).statusCode).toBe(404)
    expect((await advance(c)).json()).toMatchObject({ currentRound: 2, status: 'ASSESSING' })
    const visible = await context()
    expect(visible.statusCode, visible.body).toBe(200)
    expect(visible.json()).toMatchObject({
      batch: { lifecycleStatus: 'CLOSED', currentRound: 2 },
      application: { firstCenter: { id: c.source.id } },
      assessmentTransfer: { entryRound: 2, toCenter: { id: c.baize.id }, entryGroupCode: { round: 1, status: 'READY', imageUrl: entryQr } },
      currentRouting: { type: 'BAIZE_TRANSFER', center: { id: c.baize.id }, round: 2, groupCode: { round: 1, status: 'READY', imageUrl: entryQr } },
      stages: [{ round: 1, outcome: 'FAILED', center: { id: c.source.id }, groupCode: null }],
    })
    const image = await app.inject({ method: 'GET', url: visible.json().currentRouting.groupCode.imageUrl, headers: member })
    expect(image.statusCode, image.body).toBe(200)
    expect(image.rawPayload).toEqual(png)
    expect((await app.inject({ method: 'GET', url: entryQr, headers: outsider })).statusCode).toBe(404)
    const legacy = (await app.inject({ method: 'GET', url: '/api/v1/recruitment/results/me/stages', headers: member })).json()
    expect(legacy.currentRouting).toEqual(visible.json().currentRouting)
    expect(legacy.entryGroupCode).toEqual(visible.json().assessmentTransfer.entryGroupCode)
  })

  it('keeps original Baize members on their latest published passed QR while assessment rounds advance', async () => {
    const c = await seed()
    await prisma.recruitmentApplicationPreference.updateMany({ where: { applicationId: c.application.id }, data: { centerId: c.baize.id } })
    await prisma.recruitmentApplication.update({ where: { id: c.application.id }, data: { baizeDirection: 'UI_UX_DESIGN' } })
    await prisma.recruitmentRoundResult.update({ where: { id: c.result.id }, data: { outcome: 'PASSED' } })
    const firstQr = await bindCode(c, 1), secondQr = await bindCode(c, 2), thirdQr = await bindCode(c, 3)
    const member = await login(c.candidate.username)
    const context = async () => (await app.inject({ method: 'GET', url: '/api/v1/recruitment/results/me/context', headers: member })).json()
    await close(c)
    expect((await advance(c)).json()).toMatchObject({ currentRound: 2 })
    expect((await context()).currentRouting).toMatchObject({ type: 'PASSED_CONTINUE', center: { id: c.baize.id }, round: 2, groupCode: { round: 1, imageUrl: firstQr } })
    const firstImage = await app.inject({ method: 'GET', url: firstQr, headers: member })
    expect(firstImage.statusCode).toBe(200)
    expect(firstImage.rawPayload).toEqual(png)
    expect((await app.inject({ method: 'GET', url: secondQr, headers: member })).statusCode).toBe(404)
    expect((await record(c, 2, 'PASSED')).statusCode).toBe(201)
    expect((await advance(c)).json()).toMatchObject({ currentRound: 3 })
    expect((await context()).currentRouting).toMatchObject({ round: 3, groupCode: { round: 2, imageUrl: secondQr } })
    const secondImage = await app.inject({ method: 'GET', url: secondQr, headers: member })
    expect(secondImage.statusCode).toBe(200)
    expect(secondImage.rawPayload).toEqual(png)
    expect((await app.inject({ method: 'GET', url: thirdQr, headers: member })).statusCode).toBe(404)
  })

  it('requires OWNER, CSRF, direction and round one and rejects passing/nonadjusting/inactive candidates', async () => {
    const c = await seed()
    expect((await transfer(c, c.input, await login(c.admin.username))).statusCode).toBe(403)
    expect((await transfer(c, c.input, { ...c.headers, 'x-csrf-token': '' })).statusCode).toBe(403)
    expect((await transfer(c, { targetCenterId: c.baize.id, expectedCurrentRound: 1 })).statusCode).toBe(400)
    expect((await transfer(c, { ...c.input, baizeDirection: 'unknown' })).statusCode).toBe(400)
    expect((await transfer(c, { ...c.input, expectedCurrentRound: 2 })).statusCode).toBe(400)
    expect((await transfer(c, { ...c.input, targetCenterId: c.other.id })).statusCode).toBe(422)
    await prisma.recruitmentRoundResult.update({ where: { id: c.result.id }, data: { outcome: 'PASSED' } })
    expect((await transfer(c)).statusCode).toBe(422)
    await prisma.recruitmentRoundResult.update({ where: { id: c.result.id }, data: { outcome: 'FAILED' } })
    await prisma.recruitmentApplication.update({ where: { id: c.application.id }, data: { acceptsAdjustment: false } })
    expect((await transfer(c)).statusCode).toBe(422)
    await prisma.recruitmentApplication.update({ where: { id: c.application.id }, data: { acceptsAdjustment: true, status: 'WITHDRAWN' } })
    expect((await transfer(c)).statusCode).toBe(404)
  })

  it('routes waiting inbound candidates to Baize before advancement and excludes source administrator future writes', async () => {
    const c = await seed()
    expect((await transfer(c)).statusCode).toBe(201)
    expect((await list(c, await login(c.baizeAdmin.username))).json().items).toHaveLength(1)
    expect((await list(c, await login(c.admin.username))).json().items).toHaveLength(0)
    expect((await record(c, 2, 'PASSED')).statusCode).toBe(409)
    const proposal = await app.inject({ method: 'POST', url: `${c.base}/${c.application.id}/adjustment-proposals`, headers: await login(c.admin.username), payload: { expectedVersion: 1, targetCenterId: c.other.id } })
    expect(proposal.statusCode).toBe(403)
    const premature = await app.inject({ method: 'POST', url: `${c.base}/${c.application.id}/adjustment-decisions`, headers: c.headers, payload: { expectedVersion: 1, decision: 'ADMITTED', targetCenterId: c.other.id } })
    expect(premature.statusCode).toBe(422)
  })

  it('keeps source dashboard application history while routing waiting closed-batch assessment work to unopened Baize', async () => {
    const c = await seed()
    expect((await transfer(c)).statusCode).toBe(201)
    await close(c)
    const dashboard = async (username: string) => {
      const response = await app.inject({ method: 'GET', url: '/api/v1/admin/dashboard', headers: username === c.owner.username ? c.headers : await login(username) })
      expect(response.statusCode, response.body).toBe(200)
      return response.json().recruitment
    }
    expect(await dashboard(c.admin.username)).toMatchObject({ applicationCount: 1, assessment: { total: 0, pending: 0, adjustmentPending: 0 } })
    expect(await dashboard(c.baizeAdmin.username)).toMatchObject({ selection: 'unfinished-work', batch: { id: c.batch.id }, applicationCount: 0, assessment: { total: 1, pending: 0, adjustmentPending: 0 }, actions: [expect.objectContaining({ capability: 'recruitment.assessment.edit' })] })
    expect(await dashboard(c.owner.username)).toMatchObject({ selection: 'unfinished-work', applicationCount: 1, assessment: { total: 1, pending: 0, adjustmentPending: 0 } })
  })

  it('shows actual Baize round-two pending and failure adjustment on the dashboard without counting completed ordinary rounds', async () => {
    const c = await seed()
    const ordinary = await prisma.recruitmentApplication.create({ data: { batchId: c.batch.id, personId: c.outsider.person.id, contact: '13800000000', acceptsAdjustment: false, batchNameSnapshot: c.batch.name, batchVersionAtSubmission: 1, applicantProfileSnapshot: {}, centerConfigurationSnapshot: [], preferences: { create: { rank: 'FIRST', centerId: c.source.id, centerSnapshot: {} } } } })
    await prisma.recruitmentRoundResult.create({ data: { batchId: c.batch.id, applicationId: ordinary.id, round: 1, outcome: 'PASSED', enteredByAccountId: c.owner.id } })
    expect((await transfer(c)).statusCode).toBe(201)
    await close(c)
    await bindCode(c, 2)
    expect((await advance(c)).statusCode).toBe(201)
    const dashboard = async (username: string) => (await app.inject({ method: 'GET', url: '/api/v1/admin/dashboard', headers: username === c.owner.username ? c.headers : await login(username) })).json().recruitment
    expect(await dashboard(c.baizeAdmin.username)).toMatchObject({ applicationCount: 0, assessment: { total: 1, pending: 1, adjustmentPending: 0 } })
    expect((await record(c, 2, 'FAILED')).statusCode).toBe(201)
    expect(await prisma.recruitmentAdjustmentProposal.count()).toBe(0)
    expect(await dashboard(c.baizeAdmin.username)).toMatchObject({ assessment: { total: 1, pending: 0, adjustmentPending: 1 } })
    expect(await dashboard(c.admin.username)).toMatchObject({ applicationCount: 2, assessment: { total: 1, pending: 0, adjustmentPending: 0 } })
    expect(await dashboard(c.owner.username)).toMatchObject({ applicationCount: 2, assessment: { total: 2, pending: 0, adjustmentPending: 1 } })
    const decision = await app.inject({ method: 'POST', url: `${c.base}/${c.application.id}/adjustment-decisions`, headers: c.headers, payload: { expectedVersion: 1, decision: 'NOT_ADMITTED' } })
    expect(decision.statusCode, decision.body).toBe(201)
    expect(await dashboard(c.owner.username)).toMatchObject({ selection: 'unfinished-work', assessment: { pending: 0, adjustmentPending: 0 } })
    expect((await advance(c)).statusCode).toBe(201)
    expect(await dashboard(c.owner.username)).toMatchObject({ assessment: { pending: 0, adjustmentPending: 0, canPublish: true } })
  })

  it('previews required Baize next-round QR readiness without requiring a completed round-one QR', async () => {
    const c = await seed()
    expect((await transfer(c)).statusCode).toBe(201)
    await close(c)
    const preview = async () => {
      const response = await app.inject({ method: 'GET', url: `${c.base}/advance-preview`, headers: c.headers })
      expect(response.statusCode, response.body).toBe(200)
      return response.json()
    }
    const missing = await preview()
    expect(missing.canPublish).toBe(true)
    expect(missing.centers.find((center: { centerId: string }) => center.centerId === c.baize.id)).toMatchObject({ round: 1, eligibleCount: 0, recordedCount: 0, passedCount: 0, failedCount: 0, groupCodeStatus: 'MISSING' })
    const ready = await preview()
    expect(ready.canPublish).toBe(true)
    expect(ready.centers.find((center: { centerId: string }) => center.centerId === c.baize.id)).toMatchObject({ round: 1, eligibleCount: 0, passedCount: 0, failedCount: 0, groupCodeStatus: 'MISSING' })
    expect((await advance(c)).json()).toMatchObject({ currentRound: 2 })
  })

  it('advances a transfer-only batch into round two, preserves original FAILED publication, completes actual rounds and publishes single adjusted membership', async () => {
    const c = await seed()
    const memberHeaders = await login(c.candidate.username)
    expect((await transfer(c)).statusCode).toBe(201)
    const hidden = await app.inject({ method: 'GET', url: '/api/v1/recruitment/results/me/stages', headers: memberHeaders })
    expect(hidden.json().transfer ?? null).toBeNull()
    await close(c)
    await bindCode(c, 2)
    const r1 = await advance(c)
    expect(r1.statusCode, r1.body).toBe(201)
    expect(r1.json()).toMatchObject({ currentRound: 2, status: 'ASSESSING' })
    const stages = await app.inject({ method: 'GET', url: '/api/v1/recruitment/results/me/stages', headers: memberHeaders })
    expect(stages.json()).toMatchObject({ transfer: { entryRound: 2, fromCenter: { id: c.source.id }, toCenter: { id: c.baize.id }, baizeDirection: 'BACKEND_ARCHITECTURE' }, entryGroupCode: { round: 1, status: 'MISSING', imageUrl: null }, stages: [{ round: 1, outcome: 'FAILED', center: { id: c.source.id }, groupCode: null }] })
    expect((await list(c)).json()).toMatchObject({ pending: 1, adjustmentPending: 0 })
    expect((await advance(c)).statusCode).toBe(409)
    expect((await record(c, 2, 'PASSED')).statusCode).toBe(201)
    await bindCode(c, 3)
    expect((await advance(c)).json()).toMatchObject({ currentRound: 3, status: 'ASSESSING' })
    expect((await record(c, 3, 'PASSED')).statusCode).toBe(201)
    expect((await advance(c)).json()).toMatchObject({ status: 'READY_TO_PUBLISH' })
    const state = (await list(c)).json()
    const published = await app.inject({ method: 'POST', url: `${c.base}/publish`, headers: c.headers, payload: { expectedVersion: state.version, confirmed: true } })
    expect(published.statusCode, published.body).toBe(201)
    expect(await prisma.centerMembership.count({ where: { personId: c.candidate.person.id, centerId: c.baize.id, source: 'ADJUSTMENT' } })).toBe(1)
    expect(await prisma.publicMemberProjection.count({ where: { personId: c.candidate.person.id } })).toBe(1)
    expect(await prisma.person.findUniqueOrThrow({ where: { id: c.candidate.person.id } })).toMatchObject({ status: 'FORMAL_MEMBER', baizeDirection: 'BACKEND_ARCHITECTURE' })
    const results = await app.inject({ method: 'GET', url: '/api/v1/recruitment/results/me', headers: memberHeaders })
    expect(results.json().items[0]).toMatchObject({ finalCenter: { id: c.baize.id }, admissionSource: 'ADJUSTMENT', baizeDirection: null, finalBaizeDirection: 'BACKEND_ARCHITECTURE' })
    const context = await app.inject({ method: 'GET', url: '/api/v1/recruitment/results/me/context', headers: memberHeaders })
    expect(context.json()).toMatchObject({
      finalResult: { decision: 'ADMITTED', finalCenter: { id: c.baize.id } },
      currentRouting: { type: 'BAIZE_TRANSFER', center: { id: c.baize.id }, round: 3, groupCode: { round: 3, status: 'READY' } },
    })
    const items = await prisma.recruitmentRoundPublicationItem.findMany({ where: { applicationId: c.application.id }, include: { publication: true }, orderBy: { publication: { round: 'asc' } } })
    expect(items.map(i => [i.publication.round, i.centerIdAtPublication, i.outcome])).toEqual([[1, c.source.id, 'FAILED'], [2, c.baize.id, 'PASSED'], [3, c.baize.id, 'PASSED']])
  })

  it('permits ordinary final adjustment only after a later actual Baize failure', async () => {
    const c = await seed()
    await prisma.recruitmentBatchOpenCenter.create({ data: { batchId: c.batch.id, centerId: c.other.id } })
    expect((await transfer(c)).statusCode).toBe(201)
    await close(c); await bindCode(c, 2); expect((await advance(c)).statusCode).toBe(201)
    expect((await record(c, 2, 'FAILED')).statusCode).toBe(201)
    expect((await record(c, 3, 'PASSED')).statusCode).toBe(409)
    const decision = await app.inject({ method: 'POST', url: `${c.base}/${c.application.id}/adjustment-decisions`, headers: c.headers, payload: { expectedVersion: 1, decision: 'ADMITTED', targetCenterId: c.other.id } })
    expect(decision.statusCode, decision.body).toBe(201)
    const targetQr = await bindCode(c, 1, c.other.id)
    const member = await login(c.candidate.username)
    const context = () => app.inject({ method: 'GET', url: '/api/v1/recruitment/results/me/context', headers: member })
    expect((await context()).json()).toMatchObject({ adjustment: null, currentRouting: { type: 'BAIZE_TRANSFER', center: { id: c.baize.id } } })
    expect((await app.inject({ method: 'GET', url: targetQr, headers: member })).statusCode).toBe(404)
    expect((await advance(c)).json().status).toBe('READY_TO_PUBLISH')
    expect((await context()).json()).toMatchObject({
      adjustment: { decision: 'ADMITTED', targetCenter: { id: c.other.id }, finalPublished: false },
      currentRouting: { type: 'ADJUSTED', center: { id: c.other.id }, round: 1, groupCode: { round: 1, imageUrl: targetQr } },
    })
    const targetImage = await app.inject({ method: 'GET', url: targetQr, headers: member })
    expect(targetImage.statusCode).toBe(200)
    expect(targetImage.rawPayload).toEqual(png)
    const state = (await list(c)).json()
    expect((await app.inject({ method: 'POST', url: `${c.base}/publish`, headers: c.headers, payload: { expectedVersion: state.version, confirmed: true } })).statusCode).toBe(201)
    expect(await prisma.person.findUniqueOrThrow({ where: { id: c.candidate.person.id } })).toMatchObject({ baizeDirection: null })
    expect((await context()).json()).toMatchObject({
      finalResult: { decision: 'ADMITTED', finalCenter: { id: c.other.id } },
      currentRouting: { type: 'ADJUSTED', center: { id: c.other.id }, groupCode: { round: 1, imageUrl: targetQr } },
    })
  })

  it('serializes transfer and final adjustment and rolls back all transfer state when audit fails', async () => {
    const c = await seed()
    const audit = vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('deliberate transfer audit rollback'))
    expect((await transfer(c)).statusCode).toBe(500)
    audit.mockRestore()
    expect((await list(c)).json()).toMatchObject({ version: 1, adjustmentPending: 1 })
    const raced = await Promise.all([transfer(c), app.inject({ method: 'POST', url: `${c.base}/${c.application.id}/adjustment-decisions`, headers: c.headers, payload: { expectedVersion: 1, decision: 'ADMITTED', targetCenterId: c.other.id } })])
    expect(raced.filter(r => r.statusCode === 201)).toHaveLength(1)
    expect(raced.filter(r => r.statusCode >= 400)).toHaveLength(1)
  })

  it('invalidates an old preview and closes transfer window after round-one publication', async () => {
    const c = await seed(); await close(c)
    const old = (await app.inject({ method: 'GET', url: `${c.base}/advance-preview`, headers: c.headers })).json()
    expect((await transfer(c)).statusCode).toBe(201)
    const stale = await app.inject({ method: 'POST', url: `${c.base}/advance`, headers: c.headers, payload: { expectedVersion: 2, confirmed: true, previewFingerprint: old.previewFingerprint } })
    expect(stale.statusCode).toBe(409)
    await bindCode(c, 2)
    expect((await advance(c)).statusCode).toBe(201)
    expect((await transfer(c)).statusCode).toBe(409)
    const targets = await app.inject({ method: 'GET', url: `${c.base}/adjustment-targets?includeAssessmentTransfers=true`, headers: c.headers })
    expect(targets.json().items.find((i: { id: string }) => i.id === c.baize.id)).toMatchObject({ available: false, blockReason: 'ASSESSMENT_TRANSFER_WINDOW_CLOSED' })
  })

  it('rejects original Baize, inactive Baize and direct admission to Baize', async () => {
    const c = await seed()
    const direct = await app.inject({ method: 'POST', url: `${c.base}/${c.application.id}/adjustment-decisions`, headers: c.headers, payload: { expectedVersion: 1, decision: 'ADMITTED', targetCenterId: c.baize.id } })
    expect(direct.statusCode).toBe(422)
    expect(direct.body).toMatch(/assessment-transfers/)
    await prisma.center.update({ where: { id: c.baize.id }, data: { active: false } })
    expect((await transfer(c)).statusCode).toBe(422)
    await prisma.center.update({ where: { id: c.baize.id }, data: { active: true } })
    await prisma.recruitmentApplicationPreference.updateMany({ where: { applicationId: c.application.id }, data: { centerId: c.baize.id } })
    expect((await transfer(c)).statusCode).toBe(422)
  })

  it.each(['DRAFT', 'ARCHIVED'] as const)('closes transfer in lifecycle %s and rolls back without a version increment', async lifecycleStatus => {
    const c = await seed()
    await prisma.recruitmentBatch.update({ where: { id: c.batch.id }, data: { lifecycleStatus } })
    expect((await transfer(c)).statusCode).toBe(409)
    expect(await prisma.recruitmentAssessmentTransfer.count()).toBe(0)
    expect((await prisma.recruitmentAssessmentBatch.findUniqueOrThrow({ where: { batchId: c.batch.id } })).version).toBe(1)
  })

  it('requires actual original round-one failure and confirms current OWNER permissions under the lock', async () => {
    const c = await seed()
    await prisma.recruitmentRoundResult.delete({ where: { id: c.result.id } })
    expect((await transfer(c)).statusCode).toBe(422)
    await prisma.account.update({ where: { id: c.owner.id }, data: { status: 'DISABLED' } })
    expect((await transfer(c)).statusCode).toBe(403)
  })

  it('enforces the Baize previous-pass path even when round-three state is inconsistent', async () => {
    const c = await seed(); expect((await transfer(c)).statusCode).toBe(201)
    await close(c); await bindCode(c, 2); expect((await advance(c)).statusCode).toBe(201)
    await prisma.recruitmentAssessmentBatch.update({ where: { batchId: c.batch.id }, data: { currentRound: 3 } })
    expect((await record(c, 3, 'PASSED')).statusCode).toBe(409)
    const preview = await app.inject({ method: 'GET', url: `${c.base}/advance-preview`, headers: c.headers })
    expect(preview.statusCode).toBe(409)
    expect(await prisma.recruitmentRoundPublication.count()).toBe(1)
  })

  it.each(['PASSED', 'FAILED'] as const)('reports an incomplete path when later %s exists without its required previous pass', async outcome => {
    const c = await seed(); expect((await transfer(c)).statusCode).toBe(201)
    await close(c); await bindCode(c, 2); expect((await advance(c)).statusCode).toBe(201)
    await prisma.recruitmentAssessmentBatch.update({ where: { batchId: c.batch.id }, data: { currentRound: 3 } })
    await prisma.recruitmentRoundResult.create({ data: { batchId: c.batch.id, applicationId: c.application.id, round: 3, outcome, enteredByAccountId: c.owner.id } })
    if (outcome === 'FAILED') await prisma.recruitmentAdjustmentDecision.create({ data: { batchId: c.batch.id, applicationId: c.application.id, decision: 'NOT_ADMITTED', decidedByAccountId: c.owner.id } })
    expect((await list(c)).json()).toMatchObject({ pending: 1, canAdvance: false, advanceBlocker: { code: 'ASSESSMENT_ROUND_INCOMPLETE' } })
  })

  it('preserves source administrator historical round-one detail without exposing future Baize notes or write scope', async () => {
    const c = await seed(); expect((await transfer(c)).statusCode).toBe(201)
    await close(c); await bindCode(c, 2); expect((await advance(c)).statusCode).toBe(201)
    expect((await record(c, 2, 'PASSED')).statusCode).toBe(201)
    await prisma.recruitmentRoundResult.updateMany({ where: { applicationId: c.application.id, round: 2 }, data: { internalNote: 'Baize future note must stay private' } })
    const source = await login(c.admin.username)
    const detail = await app.inject({ method: 'GET', url: `/api/v1/admin/recruitment/batches/${c.batch.id}/applications/${c.application.id}`, headers: source })
    expect(detail.statusCode, detail.body).toBe(200)
    expect(detail.json()).toMatchObject({ originalRoundResult: { round: 1, outcome: 'FAILED', internalNote: 'original immutable failure', createdAt: c.result.createdAt.toISOString() } })
    expect(detail.body).not.toContain('Baize future note')
    expect(detail.json()).not.toHaveProperty('roundResults')
    expect((await list(c, source)).json().items).toHaveLength(0)
    const originalWrite = await app.inject({ method: 'POST', url: `${c.base}/${c.application.id}/round-results`, headers: source, payload: { expectedVersion: 1, round: 2, outcome: 'FAILED' } })
    expect(originalWrite.statusCode).toBe(403)
  })

  it('keeps an adjusted round-two failure from blocking another candidate actual round three', async () => {
    const c = await seed()
    const companion = await createLoginAccount(prisma, 'transfer-companion')
    const original = await prisma.recruitmentApplication.create({ data: { batchId: c.batch.id, personId: companion.person.id, contact: '13800000000', acceptsAdjustment: false, baizeDirection: 'UI_UX_DESIGN', batchNameSnapshot: c.batch.name, batchVersionAtSubmission: 1, applicantProfileSnapshot: {}, centerConfigurationSnapshot: [], preferences: { create: { rank: 'FIRST', centerId: c.baize.id, centerSnapshot: {} } } } })
    await prisma.recruitmentRoundResult.create({ data: { batchId: c.batch.id, applicationId: original.id, round: 1, outcome: 'PASSED', enteredByAccountId: c.owner.id } })
    expect((await transfer(c)).statusCode).toBe(201)
    await close(c); await bindCode(c, 2); expect((await advance(c)).json()).toMatchObject({ currentRound: 2, status: 'ASSESSING' })
    expect((await record(c, 2, 'FAILED')).statusCode).toBe(201)
    const recordOriginal = (round: number) => app.inject({ method: 'POST', url: `${c.base}/${original.id}/round-results`, headers: c.headers, payload: { expectedVersion: 1, round, outcome: 'PASSED' } })
    expect((await recordOriginal(2)).statusCode).toBe(201)
    expect((await app.inject({ method: 'POST', url: `${c.base}/${c.application.id}/adjustment-decisions`, headers: c.headers, payload: { expectedVersion: 1, decision: 'NOT_ADMITTED' } })).statusCode).toBe(201)
    expect((await advance(c)).json()).toMatchObject({ currentRound: 3, status: 'ASSESSING' })
    expect((await recordOriginal(3)).statusCode).toBe(201)
    expect((await list(c)).json()).toMatchObject({ pending: 0, adjustmentPending: 0, canAdvance: true })
    const advanced = await advance(c)
    expect(advanced.statusCode, advanced.body).toBe(201)
    expect(advanced.json().status).toBe('READY_TO_PUBLISH')
  })

  it('publishes transfer disclosure atomically with the original round and serializes duplicate confirmations', async () => {
    const c = await seed()
    const responses = await Promise.all([transfer(c), transfer(c)])
    expect(responses.map(r => r.statusCode).sort()).toEqual([201, 409])
    expect(await prisma.recruitmentAssessmentTransfer.count()).toBe(1)
    await close(c)
    await bindCode(c, 2)
    const audit = vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('deliberate advance rollback'))
    expect((await advance(c)).statusCode).toBe(500); audit.mockRestore()
    expect(await prisma.recruitmentRoundPublication.count()).toBe(0)
    expect(await prisma.recruitmentAssessmentTransferPublicationItem.count()).toBe(0)
    expect((await prisma.recruitmentAssessmentBatch.findUniqueOrThrow({ where: { batchId: c.batch.id } })).currentRound).toBe(1)
    expect((await advance(c)).statusCode).toBe(201)
    expect(await prisma.recruitmentAssessmentTransferPublicationItem.count()).toBe(1)
  })

  it('authorizes transfer entry QR only from its publication and later QR only from actual passing publications', async () => {
    const c = await seed(); expect((await transfer(c)).statusCode).toBe(201)
    const self = await login(c.candidate.username), outsider = await login(c.outsider.username)
    const image = (url: string, headers = self) => app.inject({ method: 'GET', url, headers })
    const urls = [await bindCode(c, 1), await bindCode(c, 2), await bindCode(c, 3)]
    const config = await app.inject({ method: 'GET', url: `/api/v1/admin/recruitment/batches/${c.batch.id}/assessment-group-codes`, headers: await login(c.baizeAdmin.username) })
    expect(config.json().centers.map((center: { id: string }) => center.id)).toEqual([c.baize.id])
    for (const url of urls) expect((await image(url)).statusCode).toBe(404)
    await close(c); expect((await advance(c)).statusCode).toBe(201)
    const entry = await image(urls[0]); expect(entry.statusCode).toBe(200); expect(entry.rawPayload).toEqual(png)
    expect(entry.headers['cache-control']).toBe('private, no-store')
    expect((await image(urls[0], outsider)).statusCode).toBe(404)
    expect((await image(urls[1])).statusCode).toBe(404)
    expect((await record(c, 2, 'PASSED')).statusCode).toBe(201)
    expect((await image(urls[1])).statusCode).toBe(404)
    expect((await advance(c)).statusCode).toBe(201)
    expect((await image(urls[1])).statusCode).toBe(200)
    expect((await image(urls[2])).statusCode).toBe(404)
    expect((await record(c, 3, 'PASSED')).statusCode).toBe(201)
    expect((await image(urls[2])).statusCode).toBe(404)
    expect((await advance(c)).statusCode).toBe(201)
    expect((await image(urls[2])).statusCode).toBe(200)
    for (const url of urls) expect((await image(url, outsider)).statusCode).toBe(404)
    const stages = (await app.inject({ method: 'GET', url: '/api/v1/recruitment/results/me/stages', headers: self })).json()
    expect(stages.entryGroupCode).toMatchObject({ round: 1, status: 'READY', imageUrl: urls[0] })
    expect(stages.stages[1].groupCode).toMatchObject({ round: 2, imageUrl: urls[1] })
    expect(JSON.stringify(stages)).not.toMatch(/internalNote|safeObjectKey|checksum|uploadId/)
  })

  it('keeps historical transfer entry QR after a later failure and denies failed-round QR', async () => {
    const c = await seed(); expect((await transfer(c)).statusCode).toBe(201)
    const entry = await bindCode(c, 1), later = await bindCode(c, 2)
    const self = await login(c.candidate.username)
    await close(c); expect((await advance(c)).statusCode).toBe(201)
    expect((await record(c, 2, 'FAILED')).statusCode).toBe(201)
    expect((await app.inject({ method: 'POST', url: `${c.base}/${c.application.id}/adjustment-decisions`, headers: c.headers, payload: { expectedVersion: 1, decision: 'NOT_ADMITTED' } })).statusCode).toBe(201)
    expect((await advance(c)).statusCode).toBe(201)
    const stage = (await app.inject({ method: 'GET', url: '/api/v1/recruitment/results/me/stages', headers: self })).json()
    expect(stage.stages[1]).toMatchObject({ outcome: 'FAILED', groupCode: null, center: { id: c.baize.id } })
    expect(stage.currentRouting).toBeNull()
    const context = (await app.inject({ method: 'GET', url: '/api/v1/recruitment/results/me/context', headers: self })).json()
    expect(context.currentRouting).toBeNull()
    expect(context.assessmentTransfer.entryGroupCode).toMatchObject({ round: 1, status: 'READY', imageUrl: entry })
    expect((await app.inject({ method: 'GET', url: entry, headers: self })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: later, headers: self })).statusCode).toBe(404)
  })

  it('serializes transfer against advance with old preview and never publishes a partial disclosure', async () => {
    const c = await seed(); await close(c)
    const preview = (await app.inject({ method: 'GET', url: `${c.base}/advance-preview`, headers: c.headers })).json()
    const race = await Promise.all([transfer(c), app.inject({ method: 'POST', url: `${c.base}/advance`, headers: c.headers, payload: { expectedVersion: preview.assessmentVersion, previewFingerprint: preview.previewFingerprint, confirmed: true } })])
    expect(race.map(r => r.statusCode)).toEqual([201, 409])
    expect(await prisma.recruitmentAssessmentTransfer.count()).toBe(1)
    expect(await prisma.recruitmentAssessmentTransferPublicationItem.count()).toBe(0)
    expect(await prisma.recruitmentRoundPublication.count()).toBe(0)
    expect(await prisma.auditEvent.count({ where: { action: 'recruitment.assessment.transferred' } })).toBe(1)
    expect((await prisma.recruitmentAssessmentBatch.findUniqueOrThrow({ where: { batchId: c.batch.id } }))).toMatchObject({ currentRound: 1, version: 2, status: 'ASSESSING' })
    await bindCode(c, 2)
    expect((await advance(c)).statusCode).toBe(201)
    expect(await prisma.recruitmentAssessmentTransferPublicationItem.count()).toBe(1)
  })
})
