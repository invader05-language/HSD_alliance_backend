import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { AuthModule } from './auth/auth.module'
import { HealthModule } from './health/health.module'
import { PrismaModule } from './prisma/prisma.module'
import { MembersModule } from './members/members.module'
import { AdminAccessModule } from './admin-access/admin-access.module'
import { RecruitmentModule } from './recruitment/recruitment.module'
import { AssessmentsModule } from './assessments/assessments.module'
import { CentersModule } from './centers/centers.module'
import { ImportsModule } from './imports/imports.module'
import { ContentModule } from './content/content.module'
import { PortalModule } from './portal/portal.module'
import { DashboardModule } from './dashboard/dashboard.module'
import { OutboxModule } from './outbox/outbox.module'
import { MediaModule } from './media/media.module'
import { UploadsModule } from './uploads/uploads.module'
import { ProjectsModule } from './projects/projects.module'
import { ActivitiesModule } from './activities/activities.module'
import { RegistrationsModule } from './registrations/registrations.module'
import { GalleriesModule } from './galleries/galleries.module'
import { ResourcesModule } from './resources/resources.module'
import { HonorsModule } from './honors/honors.module'
import { GrowthModule } from './growth/growth.module'
import { OrganizationPositionModule } from './organization-positions/organization-position.module'
import { HomepageModule } from './homepage/homepage.module'
import { AuditAdminModule } from './audit/audit-admin.module'
import { HelpModule } from './help/help.module'
import { PublicTimelineModule } from './timeline/public-timeline.module'
import { NotificationsModule } from './notifications/notifications.module'
import { PasswordRecoveryModule } from './password-recovery/password-recovery.module'

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
    }),
    PrismaModule,
    AuthModule,
    AuditAdminModule,
    MembersModule,
    AdminAccessModule,
    OrganizationPositionModule,
    HomepageModule,
    RecruitmentModule,
    AssessmentsModule,
    CentersModule,
    ImportsModule,
    ContentModule,
    PortalModule,
    DashboardModule,
    OutboxModule,
    MediaModule,
    UploadsModule,
    ProjectsModule,
    ActivitiesModule,
    RegistrationsModule,
    GalleriesModule,
    ResourcesModule,
    HonorsModule,
    GrowthModule,
    HelpModule,
    PublicTimelineModule,
    NotificationsModule,
    PasswordRecoveryModule,
    HealthModule,
  ],
})
export class AppModule {}
