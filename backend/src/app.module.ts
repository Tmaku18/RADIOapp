import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ConfigModule } from './config/config.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { SongsModule } from './songs/songs.module';
import { RadioModule } from './radio/radio.module';
import { PaymentsModule } from './payments/payments.module';
import { CreditsModule } from './credits/credits.module';
import { AdminModule } from './admin/admin.module';
import { NotificationModule } from './notifications/notification.module';
import { TasksModule } from './tasks/tasks.module';
import { EmailModule } from './email/email.module';
import { ChatModule } from './chat/chat.module';
import { PushNotificationModule } from './push-notifications/push-notification.module';
import { AppVersionModule } from './app-version/app-version.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { SuggestionsModule } from './suggestions/suggestions.module';
import { LeaderboardModule } from './leaderboard/leaderboard.module';
import { FeedModule } from './feed/feed.module';
import { SpotlightModule } from './spotlight/spotlight.module';
import { CompetitionModule } from './competition/competition.module';
import { LiveServicesModule } from './live-services/live-services.module';
import { DiscoveryModule } from './discovery/discovery.module';
import { SongStoriesModule } from './song-stories/song-stories.module';
import { ProfileStoriesModule } from './profile-stories/profile-stories.module';
import { ModerationModule } from './moderation/moderation.module';
import { CreatorNetworkModule } from './creator-network/creator-network.module';
import { ServiceMessagesModule } from './service-messages/service-messages.module';
import { JobBoardModule } from './job-board/job-board.module';
import { BrowseModule } from './browse/browse.module';
import { ServiceProvidersModule } from './service-providers/service-providers.module';
import { VenueAdsModule } from './venue-ads/venue-ads.module';
import { RefineryModule } from './refinery/refinery.module';
import { ProNetworxModule } from './pro-networx/pro-networx.module';
import { ProNetworkSubscriptionModule } from './pro-network-subscription/pro-network-subscription.module';
import { ProRadioSubscriptionModule } from './pro-radio-subscription/pro-radio-subscription.module';
import { PlaylistsModule } from './playlists/playlists.module';
import { AlbumsModule } from './albums/albums.module';
import { YieldModule } from './yield/yield.module';
import { ArtistLiveModule } from './artist-live/artist-live.module';
import { DjBoothModule } from './dj-booth/dj-booth.module';
import { StreamingModule } from './streaming/streaming.module';
import { StudiosModule } from './studios/studios.module';
import { GrowthModule } from './growth/growth.module';
import { FlagsModule } from './flags/flags.module';
import { FansModule } from './fans/fans.module';
import { NewsSignupsModule } from './news-signups/news-signups.module';
import { PresenceModule } from './presence/presence.module';
import { LoggerModule } from './common/logger';
import { SentryModule } from './common/sentry';
import { RequestIdMiddleware } from './common/middleware';

@Module({
  imports: [
    ConfigModule,
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    LoggerModule,
    SentryModule,
    AuthModule,
    UsersModule,
    SongsModule,
    RadioModule,
    PaymentsModule,
    CreditsModule,
    AdminModule,
    NotificationModule,
    TasksModule,
    EmailModule,
    ChatModule,
    PushNotificationModule,
    AppVersionModule,
    AnalyticsModule,
    SuggestionsModule,
    LeaderboardModule,
    FeedModule,
    SpotlightModule,
    CompetitionModule,
    LiveServicesModule,
    DiscoveryModule,
    SongStoriesModule,
    ProfileStoriesModule,
    ModerationModule,
    CreatorNetworkModule,
    ServiceMessagesModule,
    JobBoardModule,
    BrowseModule,
    ServiceProvidersModule,
    VenueAdsModule,
    RefineryModule,
    ProNetworxModule,
    ProNetworkSubscriptionModule,
    ProRadioSubscriptionModule,
    PlaylistsModule,
    AlbumsModule,
    YieldModule,
    ArtistLiveModule,
    StreamingModule,
    DjBoothModule,
    StudiosModule,
    GrowthModule,
    FlagsModule,
    FansModule,
    NewsSignupsModule,
    PresenceModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // Apply request ID middleware to all routes
    consumer.apply(RequestIdMiddleware).forRoutes('*');
  }
}
