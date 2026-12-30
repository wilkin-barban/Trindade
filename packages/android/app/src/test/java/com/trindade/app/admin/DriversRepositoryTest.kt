package com.trindade.app.admin

import com.trindade.app.contract.models.CreateAdminDriverRequest
import com.trindade.app.contract.models.UpdateAdminDriverRequest
import com.trindade.app.network.AdminApi
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

class DriversRepositoryTest {
    @Test fun `reads drivers and sends create and update on only the backend routes`() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(json("""{"drivers":[$driver]}"""))
            server.enqueue(json("""{"drivers":[]}"""))
            server.enqueue(json("""{"driver":$driver}""", 201))
            server.enqueue(json("""{"driver":$driver}"""))
            val repository = repository(server)

            assertEquals(1, repository.drivers()?.single()?.id)
            assertEquals(emptyList<Any>(), repository.drivers())
            assertEquals("Ana", (repository.create(CreateAdminDriverRequest(
                name = "Ana", driverType = CreateAdminDriverRequest.DriverType.fletero,
            )) as DriverWriteResult.Saved).driver.name)
            assertEquals("Ana", (repository.update(1, UpdateAdminDriverRequest(
                isActive = UpdateAdminDriverRequest.IsActive._0,
            )) as DriverWriteResult.Saved).driver.name)

            val read = server.takeRequest()
            assertEquals("GET", read.method)
            assertEquals("/api/admin/drivers", read.path)
            assertEquals("GET", server.takeRequest().method)
            val create = server.takeRequest()
            assertEquals("POST", create.method)
            assertEquals("/api/admin/drivers", create.path)
            assertEquals("Ana", Json.parseToJsonElement(create.body.readUtf8()).jsonObject["name"]?.toString()?.trim('"'))
            val update = server.takeRequest()
            assertEquals("PATCH", update.method)
            assertEquals("/api/admin/drivers/1", update.path)
            val updateBody = Json.parseToJsonElement(update.body.readUtf8()).jsonObject
            val isActivePrimitive = updateBody["is_active"] as JsonPrimitive
            assertFalse("is_active must be numeric, not string", isActivePrimitive.isString)
            assertEquals("0", isActivePrimitive.content)
            assertFalse("Untouched license_plate must be omitted without explicit null", updateBody.containsKey("license_plate"))
            assertFalse("Untouched name must be omitted without explicit null", updateBody.containsKey("name"))
        }
    }

    @Test fun `update sends empty string when license plate is cleared and omits untouched fields without explicit null`() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(json("""{"driver":$driver}"""))
            val repository = repository(server)

            val result = repository.update(1, UpdateAdminDriverRequest(
                name = "Ana Silva",
                licensePlate = "",
                isActive = UpdateAdminDriverRequest.IsActive._1,
            ))
            assertEquals("Ana", (result as DriverWriteResult.Saved).driver.name)

            val update = server.takeRequest()
            assertEquals("PATCH", update.method)
            assertEquals("/api/admin/drivers/1", update.path)
            val body = Json.parseToJsonElement(update.body.readUtf8()).jsonObject
            assertEquals("Ana Silva", body["name"]?.jsonPrimitive?.content)
            assertEquals("", body["license_plate"]?.jsonPrimitive?.content)
            val isActive = body["is_active"] as JsonPrimitive
            assertFalse("is_active must be serialized as JSON number, not string", isActive.isString)
            assertEquals("1", isActive.content)
            assertFalse("Untouched driver_type must be omitted from PATCH body, not sent as explicit null", body.containsKey("driver_type"))
        }
    }

    @Test fun `an emptied number asks for removal while an untouched one is left alone`() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(json("""{"driver":$driver}"""))
            server.enqueue(json("""{"driver":$driver}"""))
            val repository = repository(server)

            repository.update(1, UpdateAdminDriverRequest(phone = ""))

            val cleared = Json.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
            assertTrue(
                "An emptied field is the operator asking for the number to go: the endpoint reads a missing " +
                    "key as leave it alone, so the null has to be there",
                cleared.containsKey("phone"),
            )
            assertTrue(cleared["phone"] is JsonNull)

            repository.update(1, UpdateAdminDriverRequest(phone = "+55 (11) 98888-7777"))

            val set = Json.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
            assertEquals("+55 (11) 98888-7777", set["phone"]?.jsonPrimitive?.content)
        }
    }

    @Test fun `a refused read remains null and writes retain refusal status`() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(403))
            server.enqueue(MockResponse().setResponseCode(403))
            val repository = repository(server)

            assertNull(repository.drivers())
            assertEquals(
                DriverWriteResult.Refused(403),
                repository.create(CreateAdminDriverRequest(name = "Ana")),
            )
        }
    }

    @Test fun `a disconnected write is unreachable`() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START))
            assertEquals(
                DriverWriteResult.Unreachable,
                repository(server).create(CreateAdminDriverRequest(name = "Ana")),
            )
        }
    }

    @Test fun `delete hits the driver route and parses the history refusal`() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(json("{}"))
            server.enqueue(json("""{"error":"x","code":"DRIVER_HAS_HISTORY","history_counts":{"loading_schedules":3,"total":3}}""", 400))
            val repository = repository(server)

            assertEquals(DriverDeleteResult.Deleted, repository.delete(1))
            val refused = repository.delete(1) as DriverDeleteResult.Refused
            assertEquals(400, refused.status)
            assertEquals("DRIVER_HAS_HISTORY", refused.code)
            assertEquals(3, refused.historyCounts?.loadingSchedules)
            assertEquals(3, refused.historyCounts?.total)

            val first = server.takeRequest()
            assertEquals("DELETE", first.method)
            assertEquals("/api/admin/drivers/1", first.path)
            assertEquals("DELETE", server.takeRequest().method)
        }
    }

    @Test fun `parseRefused keeps a casa refusal code and stays generic without a body`() {
        val casa = DriversRepository.parseRefused(403, """{"error":"x","code":"DRIVER_CASA_ADMIN_ONLY"}""")
        assertEquals("DRIVER_CASA_ADMIN_ONLY", casa.code)
        assertNull(casa.historyCounts)
        assertEquals(DriverDeleteResult.Refused(500), DriversRepository.parseRefused(500, null))
        assertEquals(DriverDeleteResult.Refused(400), DriversRepository.parseRefused(400, "not json"))
    }

    private fun repository(server: MockWebServer) = DriversRepository(
        Retrofit.Builder().baseUrl(server.url("/"))
            .addConverterFactory(Json { ignoreUnknownKeys = true }.asConverterFactory("application/json".toMediaType()))
            .build().create(AdminApi::class.java),
    )

    private fun json(body: String, code: Int = 200) = MockResponse()
        .setResponseCode(code).setBody(body).addHeader("Content-Type", "application/json")

    private companion object {
        const val driver = """{"id":1,"name":"Ana","license_plate":null,"phone":null,"driver_type":"fletero","is_active":1,"created_by_user_id":8,"created_at":"2026-01-01","has_history":false,"history_counts":{"loading_schedules":0,"total":0}}"""
    }
}
