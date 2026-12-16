package com.trindade.app.auth

import com.trindade.app.contract.models.ChangePasswordRequest
import com.trindade.app.contract.models.ErrorEnvelope
import com.trindade.app.contract.models.LoginRequest
import com.trindade.app.contract.models.LogoutRequest
import com.trindade.app.contract.models.ProfileResponseUser
import com.trindade.app.contract.models.RefreshRequest
import com.trindade.app.contract.models.RegisterRequest
import com.trindade.app.contract.models.UpdateProfileRequest
import com.trindade.app.logging.AppLogger
import com.trindade.app.logging.NoOpAppLogger
import com.trindade.app.network.AuthApi
import com.trindade.app.network.ReauthRequest
import com.trindade.app.network.runCatchingCancellable
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.inject.Inject
import javax.inject.Singleton
import javax.net.ssl.SSLException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import retrofit2.Response

// The tag this file's one log line appears under, so a support call can be told what to grep for. Named
// after the class rather than after the screen, and declared the way `ProfileScreen`'s own tag is: the
// two log lines this app has stay readable one at a time, and logcat's `AuthRepository:D` filter reaches
// them without a second name to remember.
private const val TAG = "AuthRepository"

/**
 * Owns the session: signing in, signing out, and rotating.
 *
 * The interceptor needs a refresh it can call from a blocking thread, which is why [refreshBlocking]
 * exists alongside the suspending [refresh] rather than the interceptor reaching for the API itself.
 * Keeping the policy in the interceptor and the mechanics here is what lets each be reasoned about
 * on its own.
 */
@Singleton
class AuthRepository @Inject constructor(
    private val api: AuthApi,
    private val tokenStore: TokenStore,
    private val json: Json,
    // The default is for tests, and it is safe here for a reason that is the opposite of the one
    // `AppLogger.w` states for its own parameter. There, the throwable is required precisely so a call
    // site cannot silently drop a stack trace; here, a default cannot silently disable production
    // logging, because this class is @Singleton @Inject and no main-source code constructs it by hand.
    // Every production instance arrives through Hilt, and LoggingModule.provideAppLogger() is the only
    // binding that supplies this parameter, so the device path never takes the default. What the default
    // buys is that a test which does not care about logging does not have to name a logger it would
    // otherwise be forced to spell out. The binding production rests on is AndroidAppLogger, and the
    // claim that Hilt hands that one over is asserted by
    // packages/android/app/src/test/java/com/trindade/app/di/LoggingModuleTest.kt -- that test path is
    // where the binding is proven, not this declaration.
    private val logger: AppLogger = NoOpAppLogger,
    private val localStateCleaner: SessionLocalStateCleaner = SessionLocalStateCleaner { },
    private val aeroCredentialSyncer: AeroCredentialSyncer = AeroCredentialSyncer { },
) {

    /**
     * How many times the session's identity has changed: it has begun, or it has ended.
     *
     * What it counts is narrower than the name suggests, and the omission is the whole point. [login] moves
     * it once a session really began; [logout] and [forgetSession] move it once one has ended. [refresh]
     * deliberately does **not**, because rotating tokens is the same operator in the same session, and a
     * reader that took "the generation moved" for "somebody else is signed in" would read a rotation as a
     * change of operator. `ProfileViewModel` reads it for exactly that question, so a refresh counted here
     * would put back the leak this counter exists to close: it would treat the operator still sitting in
     * front of the screen as their predecessor. A rotation is not a new session; a login, a logout and a
     * forgotten session are.
     *
     * Monotone, so a reader compares the value it saw last with the value now and only ever asks whether the
     * two are equal -- nothing reads the number itself, and nothing else depends on its size. One counter for
     * the whole process, because this class is a singleton.
     *
     * [Volatile], because visibility and single-writer are two different claims and only one of them is the
     * language's. What the annotation guarantees is the half a plain `var` did not: a reader on another thread
     * -- `ProfileViewModel.open` reads this, and nothing in this declaration said which thread that was -- sees
     * the value some writer last wrote instead of a copy cached in its own thread. A stale read is exactly the
     * failure this counter exists to prevent: the entry would conclude the session had not changed and keep
     * the previous operator's account in front of the next one.
     *
     * What it does **not** buy is an atomic read-modify-write: `sessionGeneration++` is a read and a write, and
     * two threads doing it at once could lose one of the increments. That is not needed here, and the reason
     * is a stated convention about the call sites rather than a property of the type: all three writers --
     * [login], [logout] and [forgetSession] -- are reached from `ProfileViewModel`'s `viewModelScope`, which
     * runs on the main dispatcher, one user action at a time. [refresh] deliberately does not write at all. A
     * caller on another thread would need confinement or a `synchronized` block, and nothing here provides
     * one.
     */
    @Volatile
    var sessionGeneration: Int = 0
        private set

    /**
     * Signs in, reporting what happened rather than only whether it worked.
     *
     * The failure text comes from the server's own refusal body, because the contract sends one for
     * every failure and it is the only description of what went wrong that the client cannot invent:
     * wrong credentials, an inactive account, or something unanticipated. An unreadable or absent
     * envelope falls back to a generic sentence rather than surfacing a parse error, which would tell
     * the user nothing and look like a client bug.
     *
     * A failure that never reached the server is reported by its class and logged on the way out, and the
     * two halves are one correction rather than two features. `getOrNull()` collapsed every Throwable into
     * a single [LoginResult.Unreachable], so a timeout, a name that did not resolve, a refused connection
     * and a reply nobody could parse reached the operator as the same sentence about a missing network --
     * while the exception that said which one it had been was discarded without ever being written down.
     * Retrofit throws a transport failure out of the call instead of returning it as a status, which is
     * why the class can only be read from the Throwable.
     *
     * Every refusal path is untouched: a server answer still repeats the server's own text, and an
     * unreadable envelope still falls back to [GENERIC_REJECTION], because those cases did have an answer
     * and this change is about the ones that did not.
     */
    suspend fun login(username: String, password: String): LoginResult {
        val attempt = runCatchingCancellable {
            api.login(LoginRequest(username = username, password = password))
        }
        val response = attempt.getOrElse { failure ->
            val cause = failure.unreachableCause()
            // WARN rather than DEBUG or ERROR, and the level is a claim about the failure rather than
            // about its severity: the request failed and the app is reporting it, which is more than
            // routine typing (DEBUG) and less than something the app could not handle (ERROR) -- the
            // screen shows a sentence and the operator retries. It is also the level `ProfileScreen`'s
            // own unopenable-link line uses, so this app's logcat has one severity for "this did not
            // work" and no second vocabulary for it.
            //
            // The throwable is the third argument so its type, message and stack all reach logcat, and
            // the class is repeated in the text as well so that one grep finds the failure without
            // having to read frames: `Login failed without a usable answer: Timeout
            // (SocketTimeoutException: timeout)`. Neither the username nor the password is logged; the
            // cause and the exception are what a reader needs, and the credentials are not.
            //
            // The prefix says "without a usable answer" rather than "before the server answered", and
            // the difference is one of the values it now covers: `UnreadableBody` is an answer that
            // arrived and could not be parsed, so a prefix claiming the server never answered would be
            // false about it. Every value in the taxonomy shares the thing this wording claims -- the
            // attempt produced no answer this client could use -- and none of them shares the stronger
            // claim the old text made.
            logger.w(
                TAG,
                "Login failed without a usable answer: $cause " +
                    "(${failure.javaClass.simpleName}: ${failure.message})",
                failure,
            )
            return LoginResult.Unreachable(cause)
        }

        val body = response.body()
        val refreshToken = body?.refreshToken
        if (response.isSuccessful && body != null && refreshToken != null) {
            tokenStore.save(body.token, refreshToken)
            // The role arrives once per session, with the pair, and is recorded here rather than derived anywhere
            // else: every surface that asks what this operator may open reads it from the store.
            tokenStore.saveRole(body.user.role)
            tokenStore.saveUsername(body.user.username)
            tokenStore.saveUserId(body.user.id)
            // La puerta del primer acceso viaja con la sesión: si la cuenta entró con la temporal,
            // la app no se muestra hasta cambiarla, y eso se decide con este dato guardado.
            tokenStore.saveMustChangePassword(body.user.mustChangePassword)
            // A session begins here, whoever the operator is: see [sessionGeneration] for why this is the
            // only beginning that counts, and why the rotation in [refresh] is not a second one.
            sessionGeneration++
            // Credencial ERP propia desde el vault servidor (admin puede haberla
            // colocado/cambiado): queda cifrada local en el namespace del usuario.
            runCatchingCancellable { aeroCredentialSyncer.sync() }
            return LoginResult.Success
        }

        val rawMessage = response.errorMessage()
        val normalized = normalizeServerAuthError(rawMessage)
        return LoginResult.Rejected(message = normalized ?: GENERIC_REJECTION)
    }

    /**
     * Which kind of failure kept a request from producing a usable answer.
     *
     * "Usable" rather than "any answer at all" for the same reason the login screen's wording uses it:
     * one of the values below is an answer that arrived and could not be read, so a heading claiming the
     * server never answered would be false about it. See [UnreachableCause.UnreadableBody].
     *
     * The mapping is made once, here, and [UnreachableCause] carries the reasoning behind each value and
     * the classes it is read from. The order of the branches is not load-bearing -- the families do
     * not overlap, since `SSLException` is not a `SocketException` -- and it is the order a diagnosis gets
     * simpler in: the client's own clock first, then the address, then the transport.
     *
     * [UnreachableCause.Timeout] means the request did not answer in time (covering both OkHttp connect
     * timeout and read timeout). `SocketTimeoutException` and `ConnectException` are named although
     * `InterruptedIOException` and `SocketException` cover them. That is deliberate: the pair is what a reader
     * greps for on the device, and it says which classes this branch is about without the reader having to
     * know either hierarchy.
     *
     * [UnreachableCause.UnreadableBody] is strictly for deserialization failures (`kotlinx.serialization.SerializationException`),
     * while [UnreachableCause.Unknown] is the residue for any other unclassified Throwable -- whose own
     * type and message the log line carries, so the fallback is never the last word about what happened.
     */
    private fun Throwable.unreachableCause(): UnreachableCause = when (this) {
        is SocketTimeoutException, is InterruptedIOException -> UnreachableCause.Timeout
        is UnknownHostException, is ConnectException, is SocketException -> UnreachableCause.NoRoute
        is SSLException -> UnreachableCause.Tls
        is kotlinx.serialization.SerializationException -> UnreachableCause.UnreadableBody
        else -> UnreachableCause.Unknown
    }

    /**
     * Ends the session locally, and asks the server to end it too.
     *
     * The request goes **first** and the store is cleared **unconditionally last**, and the order is
     * the whole of this method. `/api/auth/logout` is behind `fastify.authenticate`, and the access
     * token it authenticates with is read by [AuthInterceptor] from this same store -- so clearing
     * first sent the call with no `Authorization` header at all, and the server answered 401 without
     * ever reaching `revokeSession`. That is what made this client no better than the SPA, whose
     * logout passes no body and revokes nothing either: the refresh token was dropped on the phone
     * and stayed live on the server. Sending it while the session is still in place is what makes the
     * refresh token in the body mean anything.
     *
     * The clear is unconditional, and it happens in a `finally` for a reason that a review found: the
     * revoke call **inside this function** can be **cancelled**, and a cancellation leaves by design. Written
     * after the call instead, a cancelled revoke would skip the clear entirely -- the operator taps "Sair",
     * the request dies with the screen, and the tokens stay in the Keystore: a phone that is still signed in
     * after being told to sign out.
     *
     * **The trade is deliberate and it is worth stating plainly, because a review asked for it.** A revoke
     * that is cancelled *before it reaches the server* leaves that session alive while the client has
     * discarded the only token it could have retried with. So the old sentence -- that a failed call means
     * the session is already gone server-side -- is true for a call the server refused and false for one that
     * never arrived. Between a server session that expires on its own and a phone that stays signed in, this
     * chooses the phone: the device is the thing that changes hands in the yard, and an unrevoked session
     * with no token left to present is inert from the client's side.
     */
    suspend fun logout() {
        val refreshToken = tokenStore.refreshToken()
        try {
            if (refreshToken != null) {
                runCatchingCancellable { api.logout(LogoutRequest(refreshToken = refreshToken)) }
            }
        } finally {
            // Antes de borrar la sesión: la limpieza necesita saber de quién es el estado local.
            localStateCleaner.clearForLogout()
            tokenStore.clear()
            // The session ends here whether the call arrived, was refused or was cancelled, and that is the
            // same conditional-ness the clear has: a generation left behind would go on describing the
            // session this just ended, and the entry that follows it would read the old operator's account
            // as its own.
            sessionGeneration++
        }
    }

    /**
     * Forgets the session locally without asking the server to end it.
     *
     * The one caller is a successful password change, and that call has already revoked **every**
     * session of this user on the server -- the caller's included. A logout from here would be a second
     * request whose only effect is an audit entry for a logout that did not happen, and it would be sent
     * with a token the server has just invalidated. [logout] stays the way to end a session that is
     * still live.
     */
    fun forgetSession() {
        localStateCleaner.clearForLogout()
        tokenStore.clear()
        // A session that ended without a call to the server is still a session that ended: the password
        // change that calls this has already revoked every session of this user, this one included.
        sessionGeneration++
    }

    /**
     * The signed-in operator's own profile, or null when the server cannot be asked.
     *
     * Null rather than a result type, which is what every read in this app answers. There is no business
     * answer to tell apart from a failure here: the endpoint has one refusal, `User not found`, and it
     * would say the same thing to every caller, so a result type would only give the screen a second way
     * to spell one sentence.
     */
    suspend fun profile(): ProfileResponseUser? {
        val user = runCatchingCancellable { api.profile() }.getOrNull()
            ?.takeIf { it.isSuccessful }
            ?.body()
            ?.user
        // El perfil trae la verdad del servidor sobre la puerta: si un administrador restableció la
        // contraseña con la sesión abierta, el flag guardado se entera acá y la puerta se aplica al
        // volver a primer plano o al reabrir, en vez de seguir creyendo el dato del login.
        if (user != null) {
            tokenStore.saveMustChangePassword(user.mustChangePassword)
            tokenStore.saveUserId(user.id)
        }
        return user
    }

    /**
     * Saves the operator's display name, answering with the user the server stored.
     *
     * The PATCH answers the updated user, so the caller takes that as the new truth and does not refetch:
     * a second read could only agree with, or contradict, the row this call has just written.
     *
     * Only `display_name` is sent. The request schema is `.strict()`, so any other key this body might
     * have carried -- `username`, `role` -- is refused with a 400 rather than quietly ignored, which is
     * why the request type has no other field and this method takes one string.
     */
    suspend fun saveDisplayName(displayName: String): ProfileUpdateResult {
        val response = runCatchingCancellable {
            api.updateProfile(UpdateProfileRequest(displayName = displayName))
        }.getOrNull() ?: return ProfileUpdateResult.Unreachable

        val user = response.body()?.user
        if (response.isSuccessful && user != null) return ProfileUpdateResult.Saved(user)
        return ProfileUpdateResult.Refused(response.code())
    }

    /**
     * Changes the operator's password.
     *
     * Shaped like [LoginResult] because it is the same kind of answer, and the refusal's text matters
     * for the same reason: a wrong current password answers `{ error: 'Invalid current password' }`
     * with no `message` at all, and [errorMessage] is what turns that into the sentence the operator
     * has to act on. Reporting it as a generic failure would leave them with nothing to correct.
     *
     * A 503 arrives when the database has no session store, a status the contract does not document;
     * it carries an `error` sentence as well, so it is repeated like any other refusal.
     *
     * A success revokes every session of this user on the server, including the one making this call,
     * so the caller has to end the local session rather than carry on.
     */
    suspend fun changePassword(current: String, new: String): PasswordChangeResult {
        val response = runCatchingCancellable {
            api.changePassword(ChangePasswordRequest(currentPassword = current, newPassword = new))
        }.getOrNull() ?: return PasswordChangeResult.Unreachable

        if (response.isSuccessful) return PasswordChangeResult.Changed

        val raw = response.errorMessage() ?: fallbackRefusal(response.code())
        return PasswordChangeResult.Rejected(normalizeServerAuthError(raw) ?: raw)
    }

    /**
     * A sentence for a refusal whose envelope carried nothing this client can read.
     *
     * Only the wrong-current-password case is worth its own words. Everything else the endpoint can
     * answer is either documented with a message or is a payload this client built, and naming a cause
     * for it would be inventing one.
     */
    private fun fallbackRefusal(statusCode: Int): String = when (statusCode) {
        400 -> "A senha atual está incorreta."
        else -> GENERIC
    }

    /** Rotates the session, storing the new pair. The server invalidates the one presented. */
    suspend fun refresh(): Boolean {
        val refreshToken = tokenStore.refreshToken() ?: return false

        val response = runCatchingCancellable { api.refresh(RefreshRequest(refreshToken = refreshToken)) }.getOrNull()
        val body = response?.body()
        if (response?.isSuccessful != true || body == null) return false

        // The grace window answers with a new access token and no rotated refresh token: the pair did not rotate,
        // and the session is alive. Reading that as a failure is what signed operators out mid-shift.
        val rotatedRefreshToken = body.refreshToken
        if (rotatedRefreshToken != null) {
            tokenStore.save(body.token, rotatedRefreshToken)
        } else {
            tokenStore.saveAccessToken(body.token)
        }
        // El refresh trae el flag en la raíz: una rotación también es una respuesta del servidor
        // sobre si esta cuenta debe cambiar la contraseña.
        tokenStore.saveMustChangePassword(body.mustChangePassword)
        return true
    }

    /**
     * Rotates the session from a blocking caller.
     *
     * `runBlocking` is deliberate rather than incidental: this is only ever called from an OkHttp
     * interceptor, which already runs on a thread whose whole job is to wait for one request.
     */
    fun refreshBlocking(): Boolean = runBlocking { refresh() }

    /** The access token the interceptor should attach, or null when there is no session. */
    fun accessToken(): String? = tokenStore.accessToken()

    /** Whether there is a session to resume, which is what decides between the login screen and the app. */
    fun hasSession(): Boolean = tokenStore.accessToken() != null

    /**
     * The role the current session was opened with, or null when the session has no role recorded.
     *
     * Read from the store rather than kept in memory, because a cold start has no sign-in to learn it from: the
     * app comes back to a stored session, and the navigation still has to know what to draw. The server remains
     * the authority for every call -- this value decides what is offered, never what is allowed -- and a role
     * changed on the server takes effect at the next sign-in, when the server hands the new one over.
     *
     * Null covers two states and this method does not tell them apart: there is no session at all, or there is one
     * stored before this app recorded roles. They are not interchangeable -- the second is a session this app can
     * still use, which is why [hasSession] is true while this is null -- and what they share is only the answer a
     * caller gets from them: the fallback `RolePolicy` gives a role it does not recognise. That direction offers
     * less, which is the one to fail towards, and the state resolves at the next sign-in.
     */
    fun sessionRole(): String? = tokenStore.role()

    /** El nombre con el que se abrió la sesión, o null cuando no se guardó: es el operario del payload ERP. */
    fun sessionUsername(): String? = tokenStore.username()

    /** Id de la sesión: namespace del estado local y de las claves de idempotencia. */
    fun sessionUserId(): Int? = tokenStore.userId()

    /**
     * Reautenticación contra el servidor. Solo un 2xx confirma; cualquier otra cosa (401, red,
     * servidor viejo sin la ruta) es un no: la acción sensible no se hace a ciegas.
     */
    suspend fun reauth(password: String): Boolean {
        if (password.isEmpty()) return false
        val response = runCatchingCancellable { api.reauth(ReauthRequest(password)) }.getOrNull()
        return response?.isSuccessful == true
    }

    /**
     * Si la sesión guardada debe cambiar la contraseña antes de entrar, o null cuando no se sabe.
     *
     * Null es la sesión de una versión anterior: la puerta no se puede decidir con el dato guardado y
     * hay que preguntarle al servidor antes de mostrar la app. Leer null como false dejaría entrar a
     * una cuenta con la temporal vigente, que es exactamente lo que la puerta existe para impedir.
     */
    fun sessionMustChangePassword(): Boolean? = tokenStore.mustChangePassword()

    /**
     * Completa la identidad de una sesión guardada antes de que la app la registrara.
     *
     * El nombre se escribe al iniciar sesión y viaja con el par de tokens; una sesión guardada por una versión
     * anterior no lo tiene, porque el `refresh` no lo recibe del servidor. Sin él, la pantalla no puede saber qué
     * movimientos son de esta cuenta y esconde «Reenviar» en los propios: el operario ve su baja pendiente y no
     * tiene cómo mandarla. Se resuelve una sola vez, contra el servidor, que es quien tiene la verdad.
     *
     * La misma lectura resuelve el flag de cambio obligatorio de una sesión legacy: sin ese dato la
     * puerta no se puede decidir, y un `false` acá -- sin red, o el servidor no contestó -- es lo que
     * mantiene la app cerrada con reintento y salida, en vez de entrar a ciegas.
     *
     * Devuelve `true` cuando hay identidad disponible al terminar, sea porque ya estaba o porque se recuperó.
     */
    suspend fun hydrateSessionIdentity(): Boolean {
        if (tokenStore.username() != null && tokenStore.role() != null &&
            tokenStore.mustChangePassword() != null && tokenStore.userId() != null
        ) {
            return true
        }
        if (!hasSession()) return false
        val response = runCatchingCancellable { api.me() }.getOrNull() ?: return false
        val body = response.body() ?: return false
        if (!response.isSuccessful) return false
        tokenStore.saveUsername(body.user.username)
        tokenStore.saveUserId(body.user.id)
        tokenStore.saveRole(body.user.role)
        tokenStore.saveMustChangePassword(body.user.mustChangePassword)
        return true
    }

    /**
     * Requests worker self-registration pending administrator approval.
     *
     * This endpoint is public and grants no session, tokens, or immediate access.
     * The backend creates only an inactive worker account (Trabalhador, is_active=0)
     * and answers with a neutral conditional message whether the username was newly created
     * or already existed, so no user enumeration is possible.
     *
     * Refusals (400 validation, 409 bootstrap required, 429 rate limit) are parsed and returned
     * with the server's own error message and optional Retry-After header, except that the 400 whose
     * body carries the schema validator's English `Invalid input` is reported with this client's
     * Portuguese 400 sentence instead: see [registerRefusalMessage].
     */
    suspend fun register(username: String, displayName: String, password: String): RegisterResult {
        val attempt = runCatchingCancellable {
            api.register(
                RegisterRequest(
                    username = username,
                    displayName = displayName,
                    password = password,
                ),
            )
        }
        val response = attempt.getOrElse { failure ->
            val cause = failure.unreachableCause()
            logger.w(
                TAG,
                "Register failed without a usable answer: $cause " +
                    "(${failure.javaClass.simpleName}: ${failure.message})",
                failure,
            )
            return RegisterResult.Unreachable(cause)
        }

        if (response.isSuccessful) {
            val body = response.body()
            val message = body?.message?.takeIf { it.isNotBlank() } ?: REGISTER_SUCCESS_DEFAULT
            return RegisterResult.Success(message)
        }

        val statusCode = response.code()
        val retryAfter = response.headers()["Retry-After"]?.toIntOrNull()
        val message = registerRefusalMessage(statusCode, response.errorMessage())
        return RegisterResult.Rejected(statusCode = statusCode, message = message, retryAfterSeconds = retryAfter)
    }

    /**
     * The sentence a registration refusal is reported with.
     *
     * The server's own words win, with one exception that has to be made here rather than upstream: a 400
     * whose envelope carries the schema validator's default `Invalid input` is English, names no field and
     * tells the operator nothing they could correct, so it is replaced by this client's Portuguese 400
     * fallback. The exception is deliberately exact and 400-only: a sentence this backend wrote -- in
     * Portuguese or otherwise -- is repeated untouched, so a refusal that already said what was wrong is
     * never flattened into the generic one.
     */
    private fun registerRefusalMessage(statusCode: Int, serverMessage: String?): String {
        if (statusCode == 400 && serverMessage == BACKEND_INVALID_INPUT) {
            return fallbackRegisterRefusal(statusCode)
        }
        return serverMessage ?: fallbackRegisterRefusal(statusCode)
    }

    private fun fallbackRegisterRefusal(statusCode: Int): String = when (statusCode) {
        400 -> "Dados de cadastro inválidos. Verifique as informações e tente novamente."
        409 -> "A configuração inicial do sistema é necessária antes de registrar usuários."
        429 -> "Limite de tentativas excedido. Tente novamente mais tarde."
        else -> GENERIC
    }

    /**
     * The server's message for a failed call, or null when it sent one this client cannot read.
     *
     * `message` first and `error` after it, because this backend uses one or the other and the two
     * are not interchangeable. `auth.routes.ts` sends `error` for every refusal it has and never a
     * `message` at all -- the wrong-current-password refusal is `{ error: 'Invalid current password' }`
     * and nothing more -- so decoding `message` alone turned each of them into the generic sentence,
     * which tells the operator that signing in failed and nothing about why.
     *
     * Both candidates are blank-tested, because an empty string is not a message either.
     *
     * Read through the same Json the rest of the app uses, so an unknown field in a future envelope
     * does not turn a legible refusal into a generic sentence.
     */
    private fun Response<*>.errorMessage(): String? {
        val raw = runCatching { errorBody()?.string() }.getOrNull()
        if (raw.isNullOrBlank()) return null
        val envelope = runCatching { json.decodeFromString<ErrorEnvelope>(raw) }.getOrNull() ?: return null
        return envelope.message?.takeIf { it.isNotBlank() } ?: envelope.error.takeIf { it.isNotBlank() }
    }

    companion object {
        fun normalizeServerAuthError(raw: String?): String? {
            if (raw == null) return null
            val trimmed = raw.trim()
            return when {
                trimmed.equals("Invalid current password", ignoreCase = true) ->
                    "A senha atual está incorreta."
                trimmed.equals("Password or account changed; sign in again", ignoreCase = true) ->
                    "Senha ou conta alterada; faça login novamente."
                trimmed.equals("Invalid credentials", ignoreCase = true) ->
                    "Usuário ou senha inválidos."
                trimmed.equals("Invalid input", ignoreCase = true) ->
                    "Dados inválidos. Verifique as informações e tente novamente."
                trimmed.equals("Insufficient permissions", ignoreCase = true) ->
                    "Acesso restrito a administradores."
                trimmed.equals("User not found", ignoreCase = true) ->
                    "Usuário não encontrado."
                trimmed.equals("Session expired", ignoreCase = true) ->
                    "Sessão expirada. Faça login novamente."
                trimmed.contains("UNIQUE constraint failed", ignoreCase = true) ||
                    trimmed.contains("already exists", ignoreCase = true) ->
                    "Este nome de usuário já está em uso."
                else -> raw
            }
        }

        private const val GENERIC_REJECTION = "Não foi possível entrar. Verifique os dados e tente de novo."
        private const val GENERIC = "Não foi possível concluir. Tente de novo."
        private const val CHECK_CURRENT_PASSWORD = "Confira a senha atual e tente de novo."

        /**
         * The schema validator's default refusal for a payload it could not read: English, and it names no
         * field, so it is the one refusal this client does not repeat. Matched literally rather than by
         * pattern, because the whole claim is that this exact untranslatable sentence is the one replaced.
         */
        private const val BACKEND_INVALID_INPUT = "Invalid input"

        private const val REGISTER_SUCCESS_DEFAULT =
            "Solicitação de cadastro recebida. Se o acesso for aprovado pelo administrador, a conta será ativada. Entre em contato com a administração se não conseguir acessar."
    }
}

/**
 * What saving the profile produced.
 *
 * [ReportWriteResult]'s shape, for the same reason: the PATCH answers with the updated user, so a caller
 * that grew its own copy must take the server's, and a refusal -- 400 for a payload the strict schema
 * rejects, 404 for an account that no longer exists -- is a business answer that needs different words
 * from an unreachable host. The status is carried rather than a sentence, because only the screen knows
 * what to say about each.
 */
sealed interface ProfileUpdateResult {
    data class Saved(val user: ProfileResponseUser) : ProfileUpdateResult
    data class Refused(val statusCode: Int) : ProfileUpdateResult
    data object Unreachable : ProfileUpdateResult
}

/**
 * What a password change produced.
 *
 * [LoginResult]'s shape because it is the same kind of answer: the server either agreed, refused with a
 * reason worth repeating, or was not there to answer at all. [Rejected.message] is the server's own
 * sentence whenever it sent a readable one, because a wrong current password is the operator's to fix
 * and only the server knows that is what happened.
 */
sealed interface PasswordChangeResult {
    data object Changed : PasswordChangeResult
    data class Rejected(val message: String) : PasswordChangeResult
    data object Unreachable : PasswordChangeResult
}

/**
 * What a worker registration attempt produced.
 *
 * Symmetrical with [LoginResult]:
 * - [Success] carries the neutral conditional confirmation text from the server.
 * - [Rejected] carries the HTTP status code, server-provided or fallback message, and optional Retry-After header.
 * - [Unreachable] carries the [UnreachableCause] (Timeout, NoRoute, Tls, UnreadableBody, Unknown).
 *
 * Registration never issues or stores tokens, nor alters [sessionGeneration].
 */
sealed interface RegisterResult {
    data class Success(val message: String) : RegisterResult
    data class Rejected(
        val statusCode: Int,
        val message: String,
        val retryAfterSeconds: Int? = null,
    ) : RegisterResult
    data class Unreachable(val cause: UnreachableCause) : RegisterResult
}
