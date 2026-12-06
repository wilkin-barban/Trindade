package com.trindade.app.network

import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

class ReportsExportApiTest {

    @Test(timeout = 10000L)
    fun `caption export sends captions once and normal export omits it`() {
        MockWebServer().use { server ->
            server.start()
            repeat(2) {
                server.enqueue(MockResponse().setResponseCode(200).setBody("""{"text":"Relatório"}"""))
            }
            val api = Retrofit.Builder()
                .baseUrl(server.url("/"))
                .addConverterFactory(Json.asConverterFactory("application/json".toMediaType()))
                .build()
                .create(ReportsApi::class.java)

            runBlocking {
                assertTrue(api.exportAsCaption(42).isSuccessful)
                assertTrue(api.export(42).isSuccessful)
            }

            val caption = checkNotNull(server.takeRequest(2, TimeUnit.SECONDS))
            val normal = checkNotNull(server.takeRequest(2, TimeUnit.SECONDS))
            assertEquals("GET", caption.method)
            assertEquals("/api/reports/42/export?captions=1", caption.path)
            assertEquals("GET", normal.method)
            assertEquals("/api/reports/42/export", normal.path)
        }
    }
}
