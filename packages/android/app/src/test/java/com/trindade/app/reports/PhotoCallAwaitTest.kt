package com.trindade.app.reports

import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Cancelar la espera de una foto cancela la llamada de OkHttp.
 *
 * Con `execute()` bloqueante, cancelar la corrutina abandonaba la espera pero la descarga seguía viva hasta que el
 * servidor contestara: una conexión y un hilo por foto, con la red de planta colgada. La prueba usa un servidor que
 * nunca responde y un read timeout largo, así que una implementación que no cancela tarda de más y no marca el `Call`.
 */
class PhotoCallAwaitTest {
    @Test
    fun `cancelling the wait cancels the real http call`() = runBlocking {
        val server = MockWebServer()
        server.start()
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        val client = OkHttpClient.Builder().readTimeout(30, TimeUnit.SECONDS).build()
        val call = client.newCall(Request.Builder().url(server.url("/media/1.jpg").toString()).build())
        try {
            val started = System.currentTimeMillis()
            val job = launch(Dispatchers.IO) { PhotoCallAwait.await(call) }
            delay(300)
            job.cancelAndJoin()
            val elapsed = System.currentTimeMillis() - started

            assertTrue("la llamada real quedó cancelada", call.isCanceled())
            assertTrue("no se espera el socket: ${elapsed}ms", elapsed < 5_000)
        } finally {
            server.shutdown()
        }
    }
}
