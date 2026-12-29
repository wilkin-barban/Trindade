package com.trindade.app.notifications

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.trindade.app.MainActivity
import com.trindade.app.R
import com.trindade.app.network.NotificationItemDto
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton

/** Puerto de publicación: el repositorio decide y esto publica (fakeable en JVM). */
interface NotificationSink {
    fun publish(item: NotificationItemDto, decision: PublishDecision)
    fun publishUncertainReminder(item: NotificationItemDto)
    fun publishUpdateAvailable(version: String)
}

/**
 * La única puerta a las notificaciones del sistema: crea los canales y publica.
 *
 * Canales (diseño §4): «Erros e pendências do ERP» en importancia alta con sonido y
 * vibración, y «Confirmações» en importancia baja y silencioso. El centro de avisos
 * no es un canal: vive dentro de la app.
 *
 * Tocar una notificación abre [MainActivity] con el id del aviso; la actividad lo
 * marca leído y navega al registro (ver `MainActivity`).
 */
@Singleton
class NotificationPublisher @Inject constructor(
    @ApplicationContext private val context: Context,
) : NotificationSink {
    companion object {
        const val CHANNEL_ALERTS = "erp_alerts"
        const val CHANNEL_CONFIRMATIONS = "confirmations"
        const val EXTRA_NOTIFICATION_ID = "com.trindade.app.extra.NOTIFICATION_ID"
    }

    fun createChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val alerts = NotificationChannel(
            CHANNEL_ALERTS,
            context.getString(R.string.notif_channel_alerts),
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = context.getString(R.string.notif_channel_alerts_desc)
            enableVibration(true)
        }
        val confirmations = NotificationChannel(
            CHANNEL_CONFIRMATIONS,
            context.getString(R.string.notif_channel_confirmations),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = context.getString(R.string.notif_channel_confirmations_desc)
            setSound(null, null)
            enableVibration(false)
        }
        manager.createNotificationChannels(listOf(alerts, confirmations))
    }

    fun hasPermission(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED

    override fun publish(item: NotificationItemDto, decision: PublishDecision) {
        val channel = when (decision) {
            PublishDecision.PUBLISH_ALERT -> CHANNEL_ALERTS
            PublishDecision.PUBLISH_SILENT -> CHANNEL_CONFIRMATIONS
            else -> return
        }
        if (!hasPermission()) return
        val notification = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_bell)
            .setContentTitle(item.title)
            .setContentText(item.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(item.body))
            .setAutoCancel(true)
            .setGroup(NotificationPolicy.groupKey(item))
            .setContentIntent(openCenterIntent(item.id))
            .build()
        NotificationManagerCompat.from(context)
            .notify(NotificationPolicy.systemNotificationId(item), notification)
    }

    /** Recordatorio silencioso de incierto envejecido: canal bajo, una vez por aviso. */
    override fun publishUncertainReminder(item: NotificationItemDto) {
        if (!hasPermission()) return
        val notification = NotificationCompat.Builder(context, CHANNEL_CONFIRMATIONS)
            .setSmallIcon(R.drawable.ic_bell)
            .setContentTitle(context.getString(R.string.notif_reminder_uncertain_title))
            .setContentText(item.title)
            .setStyle(NotificationCompat.BigTextStyle().bigText(item.body))
            .setAutoCancel(true)
            .setGroup(NotificationPolicy.groupKey(item))
            .setContentIntent(openCenterIntent(item.id))
            .build()
        NotificationManagerCompat.from(context)
            .notify(NotificationPolicy.reminderSystemNotificationId(item), notification)
    }

    /** I4: aviso silencioso de actualización disponible, uno por versión. */
    override fun publishUpdateAvailable(version: String) {
        if (!hasPermission()) return
        val notification = NotificationCompat.Builder(context, CHANNEL_CONFIRMATIONS)
            .setSmallIcon(R.drawable.ic_bell)
            .setContentTitle(context.getString(R.string.notif_update_available_title))
            .setContentText(context.getString(R.string.notif_update_available_body, version))
            .setAutoCancel(true)
            .setContentIntent(openCenterIntent(null))
            .build()
        NotificationManagerCompat.from(context)
            .notify(NotificationPolicy.updateSystemNotificationId(version), notification)
    }

    private fun openCenterIntent(notificationId: Int?): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            if (notificationId != null) putExtra(EXTRA_NOTIFICATION_ID, notificationId)
        }
        val requestCode = notificationId ?: 0
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }
}
