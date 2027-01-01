package com.trindade.app.admin

import com.trindade.app.contract.models.AuditOptionsResponse
import com.trindade.app.contract.models.AuditResponse
import com.trindade.app.network.AuditApi
import com.trindade.app.network.runCatchingCancellable
import java.time.LocalDate
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Repository for administrator audit log queries.
 *
 * Read-only and fail-closed: invalid queries, non-2xx responses or network failures return null
 * rather than throwing or exposing an empty envelope over an error.
 */
@Singleton
class AuditRepository @Inject constructor(
    private val api: AuditApi,
) {
    /**
     * Reads one page of audit logs.
     *
     * @param page positive 1-based page number; non-positive values fail closed returning null
     * @param action optional action filter; blank strings are omitted
     * @param entityType optional entityType filter; blank strings are omitted
     * @param userId optional positive user ID filter; non-positive values fail closed returning null
     * @param from optional inclusive start day (YYYY-MM-DD, São Paulo calendar day); malformed or
     *   impossible dates fail closed returning null
     * @param to optional inclusive end day (YYYY-MM-DD, São Paulo calendar day); malformed or
     *   impossible dates fail closed returning null
     * @return [AuditResponse] if the query succeeded, or null if refused / unreachable / invalid
     */
    suspend fun audit(
        page: Int = 1,
        action: String? = null,
        entityType: String? = null,
        userId: Int? = null,
        from: String? = null,
        to: String? = null,
    ): AuditResponse? {
        if (page < 1) return null
        if (userId != null && userId <= 0) return null

        val cleanAction = action?.trim()?.takeIf { it.isNotEmpty() }
        val cleanEntityType = entityType?.trim()?.takeIf { it.isNotEmpty() }
        val cleanFrom = from?.trim()?.takeIf { it.isNotEmpty() }
        val cleanTo = to?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanFrom != null && !isValidAuditDate(cleanFrom)) return null
        if (cleanTo != null && !isValidAuditDate(cleanTo)) return null
        if (cleanFrom != null && cleanTo != null && cleanFrom > cleanTo) return null

        return runCatchingCancellable {
            api.audit(
                page = page,
                limit = FIXED_LIMIT,
                action = cleanAction,
                entityType = cleanEntityType,
                userId = userId,
                from = cleanFrom,
                to = cleanTo,
            )
        }.getOrNull()?.takeIf { it.isSuccessful }?.body()
    }

    /**
     * Reads the distinct actions and entity types present in audit logs.
     *
     * Fails closed returning null on non-2xx or network failure so the screen can keep working
     * with the logs it already has.
     */
    suspend fun options(): AuditOptionsResponse? =
        runCatchingCancellable { api.options() }
            .getOrNull()
            ?.takeIf { it.isSuccessful }
            ?.body()

    companion object {
        const val FIXED_LIMIT = 20
    }
}

private val AUDIT_DATE_REGEX = Regex("""^\d{4}-\d{2}-\d{2}$""")

internal fun isValidAuditDate(value: String): Boolean =
    AUDIT_DATE_REGEX.matches(value) && runCatching { LocalDate.parse(value) }.isSuccess
