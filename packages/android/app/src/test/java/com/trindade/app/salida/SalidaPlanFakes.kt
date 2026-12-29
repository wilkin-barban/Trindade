package com.trindade.app.salida

import com.trindade.app.contract.models.SalidaDispatchClaim

/**
 * Plan Salida sintético para fakes: un cuerpo por itemId, en el orden pedido.
 *
 * La fecha debe ser la del movimiento que el test despacha; el repositorio valida el plan entero
 * antes de escribir, así que un fake que mienta la fecha es un plan inválido a propósito.
 */
fun salidaTestPlan(
    movementId: Int,
    date: String,
    itemIds: List<Int>,
    claimedItemIds: List<Int> = itemIds,
    attemptId: String = "salida-attempt-$movementId-${itemIds.firstOrNull() ?: 0}",
): SalidaDispatchClaim = SalidaDispatchClaim(
    movementId = movementId,
    attemptId = attemptId,
    claimedAt = "2026-12-10T12:00:00Z",
    expiresAt = "2026-12-10T12:10:00Z",
    renewed = claimedItemIds.size > itemIds.size,
    claimedItemIds = claimedItemIds,
    itemIds = itemIds,
    endpoint = SalidaDispatchClaim.Endpoint.saidasitem,
    payloadBodies = itemIds.map { itemId -> """{"itemId":$itemId,"PRO_COD":"001357","PED_DTA":"$date"}""" },
    date = date,
    readAttemptId = "salida-read-$movementId",
    readEndpoint = SalidaDispatchClaim.ReadEndpoint.movimentoitemQuestion_Mark_methodEqualPATCH,
    readBody = """{"_method":"PATCH","ENTSAI":"S"}""",
    readExpiresAt = "2026-12-10T12:10:00Z",
)
