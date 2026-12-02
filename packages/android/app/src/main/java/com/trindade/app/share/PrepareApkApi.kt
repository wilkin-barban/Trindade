package com.trindade.app.share

import com.trindade.app.contract.models.PreparedRelease
import retrofit2.Response
import retrofit2.http.POST

/**
 * The one route this module calls on the server: preparing the APK is a server job now.
 *
 * The app used to fetch `/api/app/download-apk` itself and hand the file to the chooser. That is gone for
 * two reasons: the file it fetched was whatever the server already had, so "prepare" could not produce a
 * newer one; and the same button silently created the worker and rewrote their password, which is an effect
 * on a real person's account behind an action that announced neither.
 *
 * Administrator only. A refusal carries `{code, message}` where `message` is written in English for whoever
 * reads the API; the screen never draws it. See [ShareApkPrepareError] for the sentences this client shows
 * in its place.
 */
interface PrepareApkApi {

    /**
     * Downloads the latest release on the server, verifies it and serves it from this deployment.
     *
     * A `502` is a refusal with a `code` in its body and the previously prepared release left untouched.
     */
    @POST("api/app/prepare-apk")
    suspend fun prepareApk(): Response<PreparedRelease>
}
