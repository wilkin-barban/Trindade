package com.trindade.app.di

import com.trindade.app.share.PrepareApkApi
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton
import retrofit2.Retrofit

/**
 * What Compartilhar App asks this project's own server, on the same authenticated client as the rest.
 *
 * The route is administrator-only and answers with the release the server just prepared, so this is a
 * backend call and not a file transfer: it travels on `@BackendClient` with the session token, like every
 * other module's interface in [NetworkModule].
 */
@Module
@InstallIn(SingletonComponent::class)
object ShareModule {

    @Provides
    @Singleton
    fun providePrepareApkApi(@NetworkModule.BackendClient retrofit: Retrofit): PrepareApkApi =
        retrofit.create(PrepareApkApi::class.java)
}
