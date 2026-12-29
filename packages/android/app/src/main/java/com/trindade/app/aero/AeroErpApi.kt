package com.trindade.app.aero

import kotlinx.serialization.json.JsonElement
import okhttp3.RequestBody
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Url

/**
 * The company's WebService, as this app calls it.
 *
 * Every method takes an absolute `@Url` because the base address is the pinned plant base, validated
 * before the call, and Retrofit resolves `@Url` without a base. The write/read body is the exact
 * string the Trindade server built (`payloadBodies`/`readBody`): it travels as a raw [RequestBody]
 * so no serializer on this device can reorder, drop or invent a field.
 *
 * The `Authorization` header is a parameter rather than an interceptor, and that is the security property
 * of this interface: these credentials are the factory's, they are not the app's session, and there is no
 * code path here that could attach a Trindade token to a plant request.
 */
interface AeroErpApi {

    /** `POST /usuarios`: proves the credentials and, in the same answer, the ERP's operator code. */
    @POST
    suspend fun postLogin(
        @Url url: String,
        @Header("Authorization") authorization: String,
    ): Response<JsonElement>

    /** One server-built body, verbatim, to the endpoint the server declared. */
    @POST
    suspend fun postVerbatim(
        @Url url: String,
        @Header("Authorization") authorization: String,
        @Body body: RequestBody,
    ): Response<JsonElement>
}
