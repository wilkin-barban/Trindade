package com.trindade.app.auth

/**
 * Where the session tokens live.
 *
 * An interface rather than a class for one concrete reason: the Android Keystore does not exist in a
 * JVM unit test, and the interceptor's single-flight guarantee is the part of D2 most worth testing.
 * With this seam, a fake store makes that guarantee observable without a device.
 */
interface TokenStore {

    /** The current access token, or null when there is no session. */
    fun accessToken(): String?

    /** The current refresh token, or null when there is no session. */
    fun refreshToken(): String?

    /**
     * The role the current session was opened with, or null when no role has been recorded.
     *
     * Null is not the same as no session, and a caller must not read it that way: a session stored before this
     * app recorded roles has its token pair and no role, so this answers null while [accessToken] answers a
     * token. That is the upgrade path -- an app updated from an earlier version -- and it resolves at the next
     * sign-in, which records the role the server hands over.
     *
     * Beside the tokens rather than in a store of its own, because it is the same fact: a session is what
     * the server granted at sign-in, and the role came with it. Two stores for one session is how the two
     * get to disagree.
     */
    fun role(): String?

    /**
     * El usuario con el que se abrió la sesión, o null cuando la sesión no lo guardó.
     *
     * Lo escribe el login: es el nombre que el ERP recibe en cada documento de la baja y el que la pantalla
     * muestra como operario. Se guarda en claro porque no es un secreto -- el servidor ya lo conoce -- y porque
     * el token cifrado no lo contiene.
     */
    fun username(): String? = null

    /** Id del usuario de la sesión: namespace del estado local. Null en sesión legacy sin id. */
    fun userId(): Int? = null

    /**
     * Si la sesión debe cambiar la contraseña antes de usar la app, o null cuando no se sabe.
     *
     * Null es la sesión guardada por una versión anterior, que no registró el dato: no es lo mismo que
     * false, y quien pregunta no puede leerlo como «no hace falta cambiarla». Esa sesión se resuelve
     * contra el servidor (`/me`) antes de mostrar la app, y sin respuesta no se entra: el servidor
     * rechaza todo lo demás con `auth.password_change_required` mientras el flag esté activo.
     *
     * Con default para los fakes de test, como [username]: un store de prueba que no habla del flag
     * responde «no se sabe» y no obliga a cada fake a declarar un dato que no le importa.
     */
    fun mustChangePassword(): Boolean? = null

    /**
     * Replace both tokens. Called on login and on every refresh, because the server rotates the pair
     * and the old refresh token stops being valid the moment the new one is issued.
     */
    fun save(accessToken: String, refreshToken: String)

    /**
     * Replace only the access token.
     *
     * The server has a grace window: a refresh made while the previous rotation is still being honoured answers
     * 200 with a new access token and no new refresh token. The pair did not rotate, so the stored refresh token
     * is still the valid one -- and the session is alive, which is the point of keeping it.
     */
    fun saveAccessToken(accessToken: String) {
        // Default for the stores that only exist in tests: the pair did not rotate, so the refresh token that is
        // already stored is the one to keep. A store with cheaper primitives overrides this.
        val current = refreshToken() ?: return
        save(accessToken, current)
    }

    /**
     * Record the role the session was opened with. Separate from [save] because the pair rotates and the role
     * does not -- the refresh response carries no role, a rotation is the same operator -- so only sign-in
     * calls this.
     */
    fun saveRole(role: String)

    /** El nombre de la sesión. El login lo escribe; `clear` lo borra con el resto. */
    fun saveUsername(username: String) = Unit

    fun saveUserId(userId: Int) = Unit

    /**
     * Registra si la sesión debe cambiar la contraseña. Lo escriben el login, el refresh y la
     * hidratación contra `/me`: son las tres respuestas que traen `must_change_password`.
     */
    fun saveMustChangePassword(mustChangePassword: Boolean) = Unit

    /**
     * Forget the session. Called on logout, and whenever a refresh fails: a store holding a token
     * that cannot be refreshed is worse than an empty one, because the interceptor would keep
     * offering it.
     */
    fun clear()
}
