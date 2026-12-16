package com.trindade.app.network

import java.io.IOException
import java.util.UUID
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

class IdempotencyInterceptorTest {

    private lateinit var server: MockWebServer
    private var user: Int? = 7
    private lateinit var client: OkHttpClient

    @Before
    fun setUp() {
        server = MockWebServer().also { it.start() }
        client = OkHttpClient.Builder()
            .addInterceptor(IdempotencyInterceptor(IdempotencyKeyStore()) { user })
            .build()
    }

    @After
    fun tearDown() = server.shutdown()

    private fun post(path: String, body: String = """{"a":1}"""): Request = Request.Builder()
        .url(server.url("/api$path"))
        .post(body.toRequestBody("application/json".toMediaType()))
        .build()

    /** Sends one request against a queued response and returns the key the server saw. */
    private fun keyOf(request: Request, code: Int = 500): String? {
        server.enqueue(MockResponse().setResponseCode(code).setBody("{}"))
        client.newCall(request).execute().use { }
        return server.takeRequest().getHeader(IdempotencyInterceptor.HEADER)
    }

    @Test
    fun `critical creations carry a uuid key and a retry of the same intention reuses it`() {
        for (path in listOf("/massas-launch", "/salida", "/reports", "/loading/schedules", "/admin/users")) {
            val first = keyOf(post(path))
            val retry = keyOf(post(path))
            assertTrue("$path must carry a UUID", first != null && runCatching { UUID.fromString(first) }.isSuccess)
            assertEquals("$path retry must reuse the key", first, retry)
        }
    }

    @Test
    fun `a confirmed success renews the key and a changed body is a new intention`() {
        val first = keyOf(post("/salida"), code = 201)
        val next = keyOf(post("/salida"))
        assertNotEquals(first, next)
        val changed = keyOf(post("/salida", """{"a":2}"""))
        assertNotEquals(next, changed)
        assertEquals(next, keyOf(post("/salida")))
    }

    @Test
    fun `a transport failure keeps the key for the retry`() {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        try {
            client.newCall(post("/reports")).execute().use { }
            fail("the IOException must propagate")
        } catch (expected: IOException) {
            // expected
        }
        val seen = server.takeRequest().getHeader(IdempotencyInterceptor.HEADER)
        assertEquals(seen, keyOf(post("/reports")))
    }

    @Test
    fun `non creation posts and reads carry no key`() {
        for (path in listOf("/auth/login", "/auth/reauth", "/salida/9/dispatch-claim", "/massas-launch/9/erp-result", "/stock/movements")) {
            assertNull("$path must not carry a key", keyOf(post(path)))
        }
        val get = Request.Builder().url(server.url("/api/salida")).get().build()
        assertNull(keyOf(get))
    }

    @Test
    fun `another user never shares the fingerprint of the same body`() {
        val mine = keyOf(post("/massas-launch"))
        user = 8
        val theirs = keyOf(post("/massas-launch"))
        assertNotEquals(mine, theirs)
        user = 7
        assertEquals(mine, keyOf(post("/massas-launch")))
    }

    @Test
    fun `retrying the same photo reuses the key despite a new multipart boundary`() {
        fun photo(): Request {
            val body = MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart("file", "photo.jpg", "jpeg-bytes".toRequestBody("image/jpeg".toMediaType()))
                .build()
            return Request.Builder().url(server.url("/api/salida/9/photos")).post(body).build()
        }
        assertEquals(keyOf(photo()), keyOf(photo()))
    }
}
