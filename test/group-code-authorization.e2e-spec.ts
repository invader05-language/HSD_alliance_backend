import 'reflect-metadata'
import { createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuditService } from '../src/audit/audit.service'
import { createApp } from '../src/app.factory'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'

const db = process.env.TEST_DATABASE_URL
if (!db || new URL(db).pathname !== '/hsd_test') throw new Error('Disposable hsd_test database required')
process.env.DATABASE_URL = db
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'
const realStorage = process.env.HSD_REAL_GROUP_CODE_STORAGE === 'true'
process.env.OBJECT_STORAGE_DRIVER = realStorage ? 's3' : 'memory'
process.env.MEDIA_SCANNER_DRIVER = realStorage ? 'bridge' : 'memory'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAXIAAAFyAQAAAADAX2ykAAACu0lEQVR4nO2bUWrkMAyGJTnQxwzsAXoUz82WvVlylDnAQvI44KBFsp2ZZsHxQBuSif4Ht7E/isD8tiW7yPCKenoJBzC+LFoZX8r4smhlfCnjy6KV8aWML4tWxpcy/gw8JjUAMEoDE+JVmzGPXTeMp170Anti3rNokF/bu8ylY+7mRrRtPNWievTU/JgciogfrCaO1k19zdbx1IqqyXPyzbLDdxMyQADoLwAM47bxkPE/y/cXx7rfcifWvX73318RrQELGV/n31Y22OjVKfahZwCU33jH8ZPxNXyvlr3I+nz7YPCD46eTtOgrXy0yfgf+5aee9o7Qf97TJgxq7O3iIeO/lYeY/HhNjTQhagPoJ3ftnDPlJIm7vcVPxlf5d5Qf7V9kGCU/gtCgH3QndgFlkQbf7TF+Mr4snpVM3IavfY6f+sy/h+TxOjbAfz61TOVYP7WJ2/Hm8dSLXmDPyMPDq7rXatYby5Xdw8mD7b8H5SHNGzjORWhZkHVgyIwu3HHO9xY/GV8WJ4lX56mdTQyy9UqSZP49OO8477X5QNXBhA8T2/3gG+y/Lh2Y06mZ05otdjb/Hr2+wVrQkCYuzZ5TpSN/2vweeH5dPlrFU7Ouzy6Z2OpXx78/CoC+k7OUzup4kfujScpZmAtbm8RDxv+If1nPz7oWhzn/5TSplh+9x/mKNSF6pMMhJ0kim98j8o22uQTpAvdX/dBHOqLxlyzaLuw0fjL+pfeT+FtcKybO9Wf9DDuPv1p0Un6cXzjr0nyT64aLY33YAf5m7zfe5f1kj7IWy3Ea4iI9NSwvKdHuf99iflW92NV3cr+fMqXG8qND820uQ2rVOZY2QF7KfqaX0BvHUyuqJk+d/yal+tXz/e+QytFWvzokj/b/3UVRefg/GV8WrYwvZXxZtDK+lPFl0cr4UsaXRSvjcHL+H7aM4Yz4k2VFAAAAAElFTkSuQmCC', 'base64')

describe('global round publication and private group codes', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication
  beforeAll(async () => { app = await createApp(); await app.init(); await app.getHttpAdapter().getInstance().ready() })
  beforeEach(async () => { vi.restoreAllMocks(); delete process.env.MEDIA_SCANNER_UNAVAILABLE; await resetDatabase(prisma) })
  afterAll(async () => { await app?.close(); await prisma.$disconnect() })
  async function login(username: string) {
    const r = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password: 'safe-password' } })
    expect(r.statusCode).toBe(201)
    return { cookie: authCookies(r.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': r.json().csrfToken, 'x-request-id': `qr-${username}` }
  }
  async function seed() {
    const baize = await prisma.center.create({ data: { slug: 'baize-development', name: '白泽开发中心' } })
    const media = await prisma.center.create({ data: { slug: 'new-media', name: '新媒体中心' } })
    await createLoginAccount(prisma, 'qr-owner', { adminLevel: 'OWNER' })
    await createLoginAccount(prisma, 'qr-admin', { adminLevel: 'ADMIN', adminCenterId: baize.id })
    await createLoginAccount(prisma, 'qr-colleague', { adminLevel: 'ADMIN', adminCenterId: baize.id })
    const a = await createLoginAccount(prisma, 'qr-a')
    const b = await createLoginAccount(prisma, 'qr-b')
    const batch = await prisma.recruitmentBatch.create({ data: { name: '二维码隔离测试', startAt: new Date('2026-01-01'), endAt: new Date('2026-02-01'), lifecycleStatus: 'CLOSED', openCenters: { create: [baize, media].map(c => ({ centerId: c.id })) }, assessment: { create: {} } } })
    const applications = []
    for (const [account, center] of [[a, baize], [b, media]] as const) applications.push(await prisma.recruitmentApplication.create({ data: { batchId: batch.id, personId: account.personId, contact: '13800000000', acceptsAdjustment: false, batchNameSnapshot: batch.name, batchVersionAtSubmission: 1, applicantProfileSnapshot: {}, centerConfigurationSnapshot: [], preferences: { create: { rank: 'FIRST', centerId: center.id, centerSnapshot: {} } } } }))
    const owner = await login('qr-owner'), admin = await login('qr-admin'), colleague = await login('qr-colleague'), member = await login('qr-a'), other = await login('qr-b')
    const base = `/api/v1/admin/recruitment/batches/${batch.id}`
    return { baize, media, batch, applications, owner, admin, colleague, member, other, base }
  }
  async function record(c: Awaited<ReturnType<typeof seed>>, index: number, round = 1, outcome = 'PASSED') {
    const state = await prisma.recruitmentAssessmentBatch.findUniqueOrThrow({ where: { batchId: c.batch.id } })
    const r = await app.inject({ method: 'POST', url: `${c.base}/assessments/${c.applications[index].id}/round-results`, headers: c.owner, payload: { expectedVersion: state.version, round, outcome } })
    expect(r.statusCode, r.body).toBe(201)
  }
  async function advance(c: Awaited<ReturnType<typeof seed>>, override?: object) {
    const preview = await app.inject({ method: 'GET', url: `${c.base}/assessments/advance-preview`, headers: c.owner })
    expect(preview.statusCode, preview.body).toBe(200)
    const p = preview.json()
    return app.inject({ method: 'POST', url: `${c.base}/assessments/advance`, headers: c.owner, payload: override ?? { expectedVersion: p.assessmentVersion, previewFingerprint: p.previewFingerprint, confirmed: true } })
  }
  async function upload(c: Awaited<ReturnType<typeof seed>>, round = 1, centerId = c.baize.id) {
    const url = `${c.base}/centers/${centerId}/assessment-rounds/${round}/group-code`
    const uploader = centerId === c.baize.id ? c.admin : c.owner
    const intent = await app.inject({ method: 'POST', url: `${url}/uploads`, headers: uploader, payload: { expectedVersion: 0, fileName: 'group.png', kind: 'image', mimeType: 'image/png', byteSize: png.length, checksumSha256: createHash('sha256').update(png).digest('hex') } })
    expect(intent.statusCode, intent.body).toBe(201)
    if (realStorage) expect((await fetch(intent.json().upload.url, { method: 'PUT', headers: intent.json().upload.headers, body: png })).ok).toBe(true)
    const complete = await app.inject({ method: 'POST', url: `/api/v1/admin/uploads/${intent.json().id}/complete`, headers: uploader, payload: { expectedVersion: 1, parts: [{ partNumber: 1, etag: 'test' }], ...(!realStorage ? { testContentBase64: png.toString('base64') } : {}) } })
    expect(complete.statusCode, complete.body).toBe(200)
    return { url, uploadId: intent.json().id }
  }
  it('only OWNER can preview/advance; advancing publishes every center atomically without final admission', async () => {
    const c = await seed()
    expect((await app.inject({method:'GET',url:`${c.base}/assessments/advance-preview`,headers:c.admin})).statusCode).toBe(403)
    expect((await app.inject({method:'POST',url:`${c.base}/assessments/advance`,headers:c.admin,payload:{expectedVersion:1,confirmed:true}})).statusCode).toBe(403)
    await record(c,0)
    expect((await advance(c)).statusCode).toBe(409)
    await record(c,1)
    expect((await advance(c)).statusCode).toBe(201)
    expect(await prisma.recruitmentRoundPublication.count()).toBe(1)
    expect(await prisma.recruitmentRoundPublicationItem.count()).toBe(2)
    expect(await prisma.recruitmentFinalResult.count()).toBe(0)
    expect(await prisma.centerMembership.count()).toBe(0)
    expect((await prisma.recruitmentAssessmentBatch.findUniqueOrThrow({where:{batchId:c.batch.id}})).currentRound).toBe(2)
  })
  it('hides recorded results until advancement; missing QR is allowed and stale preview is refused', async () => {
    const c=await seed()
    const p=(await app.inject({method:'GET',url:`${c.base}/assessments/advance-preview`,headers:c.owner})).json()
    await record(c,0);await record(c,1,1,'FAILED')
    expect((await app.inject({method:'GET',url:'/api/v1/recruitment/results/me/stages',headers:c.member})).json().stages).toEqual([])
    expect((await advance(c,{expectedVersion:3,previewFingerprint:p.previewFingerprint,confirmed:true})).statusCode).toBe(409)
    expect((await advance(c)).statusCode).toBe(201)
    const visible=(await app.inject({method:'GET',url:'/api/v1/recruitment/results/me/stages',headers:c.member})).json()
    expect(visible.stages).toMatchObject([{round:1,outcome:'PASSED',groupCode:{status:'MISSING',imageUrl:null}}])
    expect(JSON.stringify(visible)).not.toMatch(/internalNote|safeObjectKey|checksum/)
  })
  it('authorizes passed members and same-center colleagues; rejects public access and preserves an old image on failed replacement', async () => {
    const c=await seed();const u=await upload(c)
    const bind=await app.inject({method:'PUT',url:u.url,headers:c.admin,payload:{expectedVersion:0,uploadId:u.uploadId}})
    expect(bind.statusCode,bind.body).toBe(200)
    const legacy=(await app.inject({method:'GET',url:`${c.base}/assessment-group-codes`,headers:c.admin})).json()
    expect(JSON.stringify(legacy)).not.toMatch(/uploadId|updatedAt/)
    const configuration=(await app.inject({method:'GET',url:`${c.base}/assessment-group-codes?includeUploadMetadata=true`,headers:c.admin})).json()
    expect(configuration.centers[0].rounds[0]).toMatchObject({uploadId:u.uploadId,updatedAt:expect.any(String)})
    expect((await app.inject({method:'GET',url:`${u.url}/image`,headers:c.colleague})).statusCode).toBe(200)
    const code=bind.json();const imageUrl=`/api/v1/recruitment/results/me/group-codes/${code.id}/image?version=${code.version}`
    expect((await app.inject({method:'GET',url:imageUrl,headers:c.member})).statusCode).toBe(404)
    await record(c,0);await record(c,1);await advance(c)
    const memberProjection=(await app.inject({method:'GET',url:'/api/v1/recruitment/results/me/stages',headers:c.member})).json()
    expect(JSON.stringify(memberProjection)).not.toMatch(/uploadId|updatedAt/)
    const image=await app.inject({method:'GET',url:imageUrl,headers:c.member})
    expect(image.statusCode).toBe(200);expect(image.headers['cache-control']).toBe('private, no-store');expect(image.rawPayload).toEqual(png)
    expect((await app.inject({method:'GET',url:imageUrl,headers:c.other})).statusCode).toBe(404)
    const asset=await prisma.mediaAsset.findUniqueOrThrow({where:{uploadId:u.uploadId}})
    expect(asset.safeObjectKey).toMatch(/^private\/verified\//)
    await expect(prisma.person.update({ where: { id: c.applications[0].personId }, data: { avatarAssetId: asset.id } })).rejects.toThrow()
    if (realStorage) expect((await fetch(`${process.env.HSD_ISOLATED_MINIO_URL}/hsd-qr-test/${asset.safeObjectKey}`)).status).toBe(403)
    expect((await app.inject({method:'GET',url:`/api/v1/public/media/${asset.publicToken}`})).statusCode).toBe(404)
    expect((await app.inject({method:'PUT',url:u.url,headers:c.admin,payload:{expectedVersion:code.version,uploadId:c.batch.id}})).statusCode).toBe(409)
    expect((await app.inject({method:'GET',url:imageUrl,headers:c.member})).statusCode).toBe(200)
    expect((await app.inject({method:'PUT',url:u.url,headers:c.admin,payload:{expectedVersion:code.version,uploadId:null}})).statusCode).toBe(200)
    expect((await app.inject({method:'GET',url:imageUrl,headers:c.member})).statusCode).toBe(409)
    expect((await app.inject({method:'PUT',url:u.url,headers:c.admin,payload:{expectedVersion:code.version,uploadId:null}})).statusCode).toBe(409)
    expect((await app.inject({method:'GET',url:`${c.base}/centers/${c.media.id}/assessment-rounds/1/group-code/image`,headers:c.admin})).statusCode).toBe(403)
  })
  it('discloses all three Baize rounds on advancement and retains the original final publication flow', async () => {
    const c=await seed();await record(c,0);await record(c,1)
    for(let round=1;round<=3;round++) {
      if(round>1)await record(c,0,round)
      const p=(await app.inject({method:'GET',url:`${c.base}/assessments/advance-preview`,headers:c.owner})).json()
      expect(p.centers).toHaveLength(round===1?2:1)
      expect((await advance(c)).statusCode).toBe(201)
      expect(await prisma.recruitmentFinalResult.count()).toBe(0)
    }
    const own=(await app.inject({method:'GET',url:'/api/v1/recruitment/results/me/stages',headers:c.member})).json()
    expect(own.stages.map((s:{round:number})=>s.round)).toEqual([1,2,3])
    const state=await prisma.recruitmentAssessmentBatch.findUniqueOrThrow({where:{batchId:c.batch.id}})
    expect(state.status).toBe('READY_TO_PUBLISH')
    const final=await app.inject({method:'POST',url:`${c.base}/assessments/publish`,headers:c.owner,payload:{expectedVersion:state.version,confirmed:true}})
    expect(final.statusCode,final.body).toBe(201)
    expect((await app.inject({method:'POST',url:`${c.base}/assessments/publish`,headers:c.owner,payload:{expectedVersion:state.version,confirmed:true}})).json()).toEqual(final.json())
  })
  it('rolls back publication and advancement together; concurrent retries cannot advance twice',async()=>{
    const c=await seed();await record(c,0);await record(c,1)
    const spy=vi.spyOn(app.get(AuditService),'record').mockRejectedValueOnce(new Error('audit unavailable'))
    expect((await advance(c)).statusCode).toBe(500)
    expect(await prisma.recruitmentRoundPublication.count()).toBe(0)
    expect((await prisma.recruitmentAssessmentBatch.findUniqueOrThrow({where:{batchId:c.batch.id}})).currentRound).toBe(1)
    spy.mockRestore()
    const p=(await app.inject({method:'GET',url:`${c.base}/assessments/advance-preview`,headers:c.owner})).json()
    const input={expectedVersion:p.assessmentVersion,previewFingerprint:p.previewFingerprint,confirmed:true}
    const results=await Promise.all([advance(c,input),advance(c,input)])
    expect(results.map(r=>r.statusCode).sort()).toEqual([201,409])
    expect(await prisma.recruitmentRoundPublicationItem.count()).toBe(2)
  })
  it('rejects center parameters and ordinary later rounds; freezes published enrollment',async()=>{
    const c=await seed();await record(c,0);await record(c,1)
    expect((await advance(c,{expectedVersion:3,confirmed:true,centerId:c.baize.id})).statusCode).toBe(400)
    expect((await app.inject({method:'PUT',url:`${c.base}/centers/${c.media.id}/assessment-rounds/2/group-code`,headers:c.owner,payload:{expectedVersion:0,uploadId:null}})).statusCode).toBe(422)
    await advance(c)
    expect((await app.inject({method:'POST',url:`${c.base}/reopen`,headers:c.owner,payload:{expectedVersion:1,confirmed:true}})).statusCode).toBe(409)
    expect((await app.inject({method:'POST',url:`${c.base}/assessments/${c.applications[0].id}/round-results`,headers:c.owner,payload:{expectedVersion:4,round:1,outcome:'FAILED'}})).statusCode).toBe(409)
  })
  it('makes completed historical rounds visible only on explicit OWNER advancement',async()=>{
    const c=await seed();await record(c,0);await record(c,1)
    await prisma.recruitmentAssessmentBatch.update({where:{batchId:c.batch.id},data:{currentRound:2}})
    await record(c,0,2)
    const preview=(await app.inject({method:'GET',url:`${c.base}/assessments/advance-preview`,headers:c.owner})).json()
    expect(preview.roundsToPublish).toEqual([1,2])
    expect((await advance(c)).statusCode).toBe(201)
    expect(await prisma.recruitmentRoundPublication.count()).toBe(2)
    await prisma.recruitmentRoundResult.deleteMany({where:{applicationId:c.applications[0].id,round:3}})
    expect((await app.inject({method:'GET',url:'/api/v1/recruitment/results/me/stages',headers:c.member})).json().stages).toHaveLength(2)
  })
  it('includes empty centers without blocking advancement',async()=>{
    const c=await seed();const empty=await prisma.center.create({data:{slug:'empty',name:'空中心'}})
    await prisma.recruitmentBatchOpenCenter.create({data:{batchId:c.batch.id,centerId:empty.id}})
    await record(c,0);await record(c,1)
    const p=(await app.inject({method:'GET',url:`${c.base}/assessments/advance-preview`,headers:c.owner})).json()
    expect(p.centers.find((row:{centerId:string})=>row.centerId===empty.id)).toMatchObject({eligibleCount:0,missingCount:0})
    expect((await advance(c)).statusCode).toBe(201)
  })
  it('refuses a later round with a missing earlier pass',async()=>{
    const c=await seed();await record(c,1)
    await prisma.recruitmentAssessmentBatch.update({where:{batchId:c.batch.id},data:{currentRound:2}})
    const state=await prisma.recruitmentAssessmentBatch.findUniqueOrThrow({where:{batchId:c.batch.id}})
    const result=await app.inject({method:'POST',url:`${c.base}/assessments/${c.applications[0].id}/round-results`,headers:c.owner,payload:{expectedVersion:state.version,round:2,outcome:'PASSED'}})
    expect(result.statusCode).toBe(409)
    expect(await prisma.recruitmentRoundPublication.count()).toBe(0)
  })
  it('serves the actual final center QR to an adjusted admission, independently of a failed first preference',async()=>{
    const c=await seed();await prisma.recruitmentApplication.update({where:{id:c.applications[0].id},data:{acceptsAdjustment:true}})
    await record(c,0,1,'FAILED');await record(c,1)
    const decided=await app.inject({method:'POST',url:`${c.base}/assessments/${c.applications[0].id}/adjustment-decisions`,headers:c.owner,payload:{expectedVersion:3,decision:'ADMITTED',targetCenterId:c.media.id}})
    expect(decided.statusCode,decided.body).toBe(201)
    const image=await upload(c,1,c.media.id)
    expect((await app.inject({method:'PUT',url:image.url,headers:c.owner,payload:{expectedVersion:0,uploadId:image.uploadId}})).statusCode).toBe(200)
    expect((await advance(c)).statusCode).toBe(201)
    const state=await prisma.recruitmentAssessmentBatch.findUniqueOrThrow({where:{batchId:c.batch.id}})
    expect((await app.inject({method:'POST',url:`${c.base}/assessments/publish`,headers:c.owner,payload:{expectedVersion:state.version,confirmed:true}})).statusCode).toBe(201)
    const results=(await app.inject({method:'GET',url:'/api/v1/recruitment/results/me/stages',headers:c.member})).json()
    expect(results.stages[0]).toMatchObject({outcome:'FAILED',groupCode:null})
    expect(results.finalGroupCode).toMatchObject({round:1,status:'READY'})
    expect((await app.inject({method:'GET',url:results.finalGroupCode.imageUrl,headers:c.member})).statusCode).toBe(200)
  })
  it('keeps archived legacy final results readable and final publication retries harmless without retroactive stage disclosure',async()=>{
    const c=await seed()
    await prisma.recruitmentFinalResult.create({data:{batchId:c.batch.id,applicationId:c.applications[0].id,personId:c.applications[0].personId,decision:'ADMITTED',finalCenterId:c.baize.id,admissionSource:'FIRST_CHOICE',publishedAt:new Date()}})
    await prisma.recruitmentAssessmentBatch.update({where:{batchId:c.batch.id},data:{status:'PUBLISHED',publishedAt:new Date(),currentRound:3}})
    await prisma.recruitmentBatch.update({where:{id:c.batch.id},data:{lifecycleStatus:'ARCHIVED'}})
    const repeated=await app.inject({method:'POST',url:`${c.base}/assessments/publish`,headers:c.owner,payload:{expectedVersion:1,confirmed:true}})
    expect(repeated.statusCode,repeated.body).toBe(201)
    expect(await prisma.recruitmentRoundPublication.count()).toBe(0)
    const own=(await app.inject({method:'GET',url:'/api/v1/recruitment/results/me/stages',headers:c.member})).json()
    expect(own.stages).toEqual([]);expect(own.finalGroupCode).toMatchObject({round:3,status:'MISSING'})
  })
  it.runIf(realStorage)('prepares real scanned images for two centers and all three Baize rounds',async()=>{
    const c=await seed();await record(c,0);await record(c,1)
    const ordinary=await upload(c,1,c.media.id)
    expect((await app.inject({method:'PUT',url:ordinary.url,headers:c.owner,payload:{expectedVersion:0,uploadId:ordinary.uploadId}})).statusCode).toBe(200)
    for(let round=1;round<=3;round++) {
      if(round>1)await record(c,0,round)
      const u=await upload(c,round)
      expect((await app.inject({method:'PUT',url:u.url,headers:c.admin,payload:{expectedVersion:0,uploadId:u.uploadId}})).statusCode).toBe(200)
      expect((await advance(c)).statusCode).toBe(201)
    }
    const response=await app.inject({method:'GET',url:'/api/v1/recruitment/results/me/stages',headers:c.member})
    expect(response.json().stages.every((stage:{groupCode:{status:string}})=>stage.groupCode.status==='READY')).toBe(true)
    if(process.env.HSD_SCREENSHOT_FIXTURE) {
      const previewBatch = await prisma.recruitmentBatch.create({data:{name:'推进确认隔离测试',startAt:new Date('2026-01-01'),endAt:new Date('2026-02-01'),lifecycleStatus:'CLOSED',openCenters:{create:[c.baize,c.media].map(center=>({centerId:center.id}))},assessment:{create:{}}}})
      const previewApplications = []
      for(const [index,center] of [c.baize,c.media].entries()) {
        previewApplications.push(await prisma.recruitmentApplication.create({data:{batchId:previewBatch.id,personId:c.applications[index].personId,contact:'13800000000',acceptsAdjustment:false,batchNameSnapshot:previewBatch.name,batchVersionAtSubmission:1,applicantProfileSnapshot:{},centerConfigurationSnapshot:[],preferences:{create:{rank:'FIRST',centerId:center.id,centerSnapshot:{}}}}}))
      }
      const previewContext={...c,batch:previewBatch,applications:previewApplications,base:`/api/v1/admin/recruitment/batches/${previewBatch.id}`}
      await record(previewContext,0);await record(previewContext,1)
      const {writeFileSync}=await import('node:fs');writeFileSync(process.env.HSD_SCREENSHOT_FIXTURE,JSON.stringify({batchId:c.batch.id,previewBatchId:previewBatch.id,baizeId:c.baize.id,mediaId:c.media.id}))
    }
  })

})
