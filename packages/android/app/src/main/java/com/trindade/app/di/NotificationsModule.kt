package com.trindade.app.di

import android.content.Context
import com.trindade.app.auth.TokenStore
import com.trindade.app.network.NotificationsApi
import com.trindade.app.notifications.NotificationPublisher
import com.trindade.app.notifications.NotificationSink
import com.trindade.app.notifications.NotificationStore
import com.trindade.app.notifications.SharedPrefsNotificationStore
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton
import retrofit2.Retrofit

@Module
@InstallIn(SingletonComponent::class)
object NotificationsModule {

    @Provides
    @Singleton
    fun provideNotificationsApi(
        @NetworkModule.BackendClient retrofit: Retrofit,
    ): NotificationsApi = retrofit.create(NotificationsApi::class.java)

    @Provides
    @Singleton
    fun provideNotificationSink(publisher: NotificationPublisher): NotificationSink = publisher

    @Provides
    @Singleton
    fun provideNotificationStore(
        @ApplicationContext context: Context,
        tokenStore: TokenStore,
    ): NotificationStore = SharedPrefsNotificationStore(context, tokenStore)
}
