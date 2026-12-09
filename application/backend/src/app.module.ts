import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ServeStaticModule } from '@nestjs/serve-static';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';
import { PrismaModule } from './prisma/prisma.module';
import { DispatchPolicyModule } from './dispatch-policy/dispatch-policy.module';
import { CacheModule } from './cache/cache.module';
import { AuditModule } from './audit/audit.module';
import { AuthActivitiesModule } from './auth-activities/auth-activities.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { RoleGuard } from './common/guards/role.guard';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { RolesModule } from './roles/roles.module';
import { PermissionsModule } from './permissions/permissions.module';
import { ToursModule } from './tours/tours.module';
import { TourCategoriesModule } from './tour-categories/tour-categories.module';
import { BookingModule } from './booking/booking.module';
import { AssignmentsModule } from './assignments/assignments.module';
import { CompanyProfileModule } from './company-profile/company-profile.module';
import { AuditLogsModule } from './audit-logs/audit-logs.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { RawDataModule } from './raw-data/raw-data.module';
import { ParsingModule } from './parsing/parsing.module';
import { QueuesModule } from './queues/queues.module';
import { DriveModule } from './drive/drive.module';
import { StorageModule, uploadRootPath } from './storage';
import { NotificationsModule } from './notifications/notifications.module';
import { LeavesModule } from './leaves/leaves.module';
import { CoordinatesModule } from './coordinates/coordinates.module';
import { RoutePricesModule } from './route-prices/route-prices.module';
import { TransportationProvidersModule } from './transportation-providers/transportation-providers.module';
import { TransportRequestsModule } from './transport-requests/transport-requests.module';
import { AccountingModule } from './accounting/accounting.module';
import { PaymentModule } from './payment/payment.module';
import { PartnersModule } from './partners/partners.module';
import { GuideConfirmationModule } from './guide-confirmation/guide-confirmation.module';
import { GuideHoldsModule } from './guide-holds/guide-holds.module';
import { HotelsModule } from './hotels/hotels.module';
import { SystemClockModule } from './common/system-clock/system-clock.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }]),
    ScheduleModule.forRoot(),
    PrismaModule,
    DispatchPolicyModule,
    StorageModule,
    CacheModule,
    AuditModule,
    AuthActivitiesModule,
    AuthModule,
    UsersModule,
    RolesModule,
    PermissionsModule,
    ToursModule,
    TourCategoriesModule,
    BookingModule,
    AssignmentsModule,
    CompanyProfileModule,
    AuditLogsModule,
    DashboardModule,
    IngestionModule,
    RawDataModule,
    ParsingModule,
    QueuesModule,
    DriveModule,
    NotificationsModule,
    LeavesModule,
    CoordinatesModule,
    RoutePricesModule,
    TransportationProvidersModule,
    TransportRequestsModule,
    AccountingModule,
    PaymentModule,
    PartnersModule,
    GuideConfirmationModule,
    GuideHoldsModule,
    HotelsModule,
    SystemClockModule,
    ServeStaticModule.forRoot({
      rootPath: uploadRootPath(),
      serveRoot: '/uploads',
    }),
  ],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard }, // runs first: authenticate + attach req.user
    { provide: APP_GUARD, useClass: RoleGuard }, // runs after: check role/permission
    { provide: APP_GUARD, useClass: ThrottlerGuard }, // global rate-limit
  ],
})
export class AppModule {}
