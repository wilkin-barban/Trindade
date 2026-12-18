package com.trindade.app

import android.app.Application
import androidx.hilt.work.HiltWorkerFactory
import androidx.work.Configuration
import com.trindade.app.notifications.NotificationPollWorker
import com.trindade.app.notifications.NotificationPublisher
import dagger.hilt.android.HiltAndroidApp
import javax.inject.Inject

@HiltAndroidApp
class TrindadeApp : Application(), Configuration.Provider {

    @Inject
    lateinit var workerFactory: HiltWorkerFactory

    @Inject
    lateinit var notificationPublisher: NotificationPublisher

    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder().setWorkerFactory(workerFactory).build()

    override fun onCreate() {
        super.onCreate()
        // Los canales existen desde el arranque: una notificación publicada por el
        // sondeo con la app cerrada no puede esperar a que alguien abra una pantalla.
        notificationPublisher.createChannels()
        // El sondeo periódico se programa una vez (KEEP): reabrir la app no lo duplica.
        NotificationPollWorker.schedule(this)
    }
}
