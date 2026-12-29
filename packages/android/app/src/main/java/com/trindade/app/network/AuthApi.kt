package com.trindade.app.network

import com.trindade.app.contract.models.ChangePasswordRequest
import com.trindade.app.contract.models.LoginRequest
import com.trindade.app.contract.models.LoginResponse
import com.trindade.app.contract.models.LogoutRequest
import com.trindade.app.contract.models.ProfileResponse
import com.trindade.app.contract.models.RefreshRequest
import com.trindade.app.contract.models.RefreshResponse
import com.trindade.app.contract.models.RegisterRequest
import com.trindade.app.contract.models.RegisterResponse
import com.trindade.app.contract.models.SetupStatusResponse
import com.trindade.app.contract.models.UpdateProfileRequest
import kotlinx.serialization.Serializable
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.PATCH
import retrofit2.http.POST

/**
 * The authentication surface, written by hand rather than generated.
 *
 * The types come from the generated contract, but the calls do not: a generated client would expose
 * all thirty-seven operations, including the admin and audit surfaces this app has no business
 * reaching, and it would fix a shape for the calls that is the generator's choice rather than this
 * client's. The interface is where the caller's intent lives, so it is written.
 *
 * Every call returns [Response] rather than the body directly. The reason is the auth flow: a 401 on
 * almost any call is the signal to refresh and retry, while a 400 carries a validation message worth
 * showing, and both arrive as a non-2xx status that a bare return type would flatten into one
 * exception. Returning the response lets each caller decide which of those it is looking at.
 *
 * The paths are relative to the configured base URL, which ends in a slash, so they must not begin
 * with one.
 */
interface AuthApi {

    /** Exchange credentials for an access token and a refresh session. */
    @POST("api/auth/login")
    suspend fun login(@Body body: LoginRequest): Response<LoginResponse>

    /** Rotate a refresh session into a new token pair. */
    @POST("api/auth/refresh")
    suspend fun refresh(@Body body: RefreshRequest): Response<RefreshResponse>

    /**
     * End the session. Idempotent by contract: an unknown or already-ended token still succeeds, so a
     * client can clear local state without treating a failure as unfinished business.
     *
     * Status only: the server answers `{"success":true}` with a JSON boolean, and the generated
     * `SuccessResponse` types that field as an enum literal. Declaring the body made Retrofit throw while
     * decoding a 200, which the caller could only read as a server it never reached.
     */
    @POST("api/auth/logout")
    suspend fun logout(@Body body: LogoutRequest): Response<Unit>

    /** The authenticated user, as the server sees them. */
    @GET("api/auth/me")
    suspend fun me(): Response<ProfileResponse>

    /** The authenticated user's profile. */
    @GET("api/auth/profile")
    suspend fun profile(): Response<ProfileResponse>

    @PATCH("api/auth/profile")
    suspend fun updateProfile(@Body body: UpdateProfileRequest): Response<ProfileResponse>

    /**
     * Change the password. The server ends every session as part of this, including the one making
     * the call, so a success here means the client must sign in again rather than carry on.
     *
     * Status only, for the same reason as [logout]: the body is a boolean the client never reads.
     */
    @POST("api/auth/change-password")
    suspend fun changePassword(@Body body: ChangePasswordRequest): Response<Unit>

    /**
     * Whether setup is still required, which is only true while no user exists at all.
     *
     * `POST api/auth/setup` is deliberately absent here: SEC-01 retired it, the contract documents it as
     * always answering 410 with no request or response body, and a callable declaration for an endpoint that
     * cannot succeed would state a shape the wire does not have.
     */
    /**
     * Reautenticación (Fase 3): confirma la contraseña de Trindade antes de una acción sensible
     * (cambiar la credencial ERP). DTO local hasta que integración regenere el contrato.
     */
    @POST("api/auth/reauth")
    suspend fun reauth(@Body body: ReauthRequest): Response<Unit>

    @GET("api/auth/setup/status")
    suspend fun setupStatus(): Response<SetupStatusResponse>

    /**
     * Request worker enrollment pending administrator approval.
     * Answers 200 with a neutral conditional message whether the username was newly created
     * or already existed, so no user enumeration is possible.
     */
    @POST("api/auth/register")
    suspend fun register(@Body body: RegisterRequest): Response<RegisterResponse>
}

/** Cuerpo de `POST /api/auth/reauth`: solo la contraseña actual, nunca se registra. */
@Serializable
data class ReauthRequest(val password: String)
