import type { PrismaClient } from '@prisma/client'

export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  await prisma.recruitmentAssessmentTransferPublicationItem.deleteMany()
  await prisma.recruitmentAssessmentTransfer.deleteMany()
  await prisma.recruitmentRoundPublicationItem.deleteMany()
  await prisma.recruitmentRoundPublication.deleteMany()
  await prisma.recruitmentRoundGroupCode.deleteMany()
  await prisma.loginRateLimit.deleteMany()
  await prisma.passwordRecoveryRateLimit.deleteMany()
  await prisma.passwordRecoveryRequest.deleteMany()
  await prisma.honor.deleteMany()
  await prisma.helpDocument.updateMany({ data: { workingRevisionId: null, publishedRevisionId: null } })
  await prisma.helpRevision.deleteMany()
  await prisma.helpDocument.deleteMany()
  await prisma.growthRecord.deleteMany()
  await prisma.activityRegistration.deleteMany()
  await prisma.activity.updateMany({ data: { registrationTemplateRevisionId: null } })
  await prisma.activityRegistrationTemplate.updateMany({ data: { workingRevisionId: null, publishedRevisionId: null } })
  await prisma.activityRegistrationTemplateRevision.deleteMany()
  await prisma.activityRegistrationTemplate.deleteMany()
  await prisma.resource.updateMany({ data: { workingVersionId: null, publishedVersionId: null } })
  await prisma.resourceVersion.deleteMany()
  await prisma.resource.deleteMany()
  await prisma.gallery.updateMany({ data: { workingRevisionId: null, publishedRevisionId: null } })
  await prisma.galleryPublishedMediaReference.deleteMany()
  await prisma.galleryRevision.deleteMany()
  await prisma.gallery.deleteMany()
  await prisma.projectPublishedMediaReference.deleteMany()
  await prisma.projectRevisionMember.deleteMany()
  await prisma.activityPublishedMediaReference.deleteMany()
  await prisma.project.updateMany({ data: { workingRevisionId: null, publishedRevisionId: null } })
  await prisma.activity.updateMany({ data: { workingRevisionId: null, publishedRevisionId: null } })
  await prisma.projectRevision.deleteMany()
  await prisma.activityRevision.deleteMany()
  await prisma.organizationPosition.deleteMany()
  await prisma.project.deleteMany()
  await prisma.activity.deleteMany()
  await prisma.contentPublishedMediaReference.deleteMany()
  await prisma.portalPublishedMediaReference.deleteMany()
  await prisma.mediaAttachment.deleteMany()
  await prisma.publicMemberProjection.deleteMany()
  await prisma.person.updateMany({ data: { avatarAssetId: null, avatarApproved: false } })
  await prisma.mediaAsset.deleteMany()
  await prisma.upload.deleteMany()
  await prisma.automationReceipt.deleteMany()
  await prisma.outboxEvent.deleteMany()
  await prisma.portalPublication.deleteMany()
  await prisma.portalConfigurationDocument.updateMany({ data: { workingRevisionId: null } })
  await prisma.portalConfigurationEntry.deleteMany()
  await prisma.portalConfigurationRevision.deleteMany()
  await prisma.portalConfigurationDocument.deleteMany()
  await prisma.contentDocument.updateMany({ data: { workingRevisionId: null, publishedRevisionId: null } })
  await prisma.contentRevision.deleteMany()
  await prisma.contentDocument.deleteMany()
  await prisma.recruitmentFinalResult.deleteMany()
  await prisma.recruitmentAdjustmentDecision.deleteMany()
  await prisma.recruitmentAdjustmentProposal.deleteMany()
  await prisma.recruitmentRoundResult.deleteMany()
  await prisma.recruitmentAssessmentBatch.deleteMany()
  await prisma.recruitmentInterviewSelection.deleteMany()
  await prisma.recruitmentApplicationPreference.deleteMany()
  await prisma.recruitmentApplication.deleteMany()
  await prisma.recruitmentInterviewSlot.deleteMany()
  await prisma.recruitmentBatchResponsibleAccount.deleteMany()
  await prisma.recruitmentBatchOpenCenter.deleteMany()
  await prisma.recruitmentBatch.deleteMany()
  await prisma.memberNotification.deleteMany()
  await prisma.auditEvent.deleteMany()
  await prisma.centerLeadership.deleteMany()
  await prisma.coreMemberRelation.deleteMany()
  await prisma.publicMemberProjection.deleteMany()
  await prisma.centerMembership.deleteMany()
  await prisma.session.deleteMany()
  await prisma.account.deleteMany()
  await prisma.person.deleteMany()
  await prisma.center.deleteMany()
  const template = await prisma.activityRegistrationTemplate.create({ data: { key: 'global', version: 1 } })
  const revision = await prisma.activityRegistrationTemplateRevision.create({ data: { templateId: template.id, revisionNumber: 1, fields: [], publishedAt: new Date() } })
  await prisma.activityRegistrationTemplate.update({ where: { id: template.id }, data: { workingRevisionId: revision.id, publishedRevisionId: revision.id } })
}

export const personFixture = (studentId: string) => ({
  studentId,
  name: '测试成员',
  grade: '2026',
  className: '软件工程 1 班',
})

export const accountFixture = (personId: string, username: string) => ({
  personId,
  username,
  passwordHash: 'test-only-hash',
})

export async function seedOwnerActor(prisma: PrismaClient) {
  const person = await prisma.person.upsert({
    where: { studentId: 'test-owner-000001' },
    update: { status: 'FORMAL_MEMBER' },
    create: {
      ...personFixture('test-owner-000001'),
      name: '测试站长',
      status: 'FORMAL_MEMBER',
    },
  })

  return prisma.account.upsert({
    where: { username: 'test-owner' },
    update: {
      adminLevel: 'OWNER',
      mustChangePassword: false,
    },
    create: {
      ...accountFixture(person.id, 'test-owner'),
      adminLevel: 'OWNER',
      mustChangePassword: false,
    },
  })
}
