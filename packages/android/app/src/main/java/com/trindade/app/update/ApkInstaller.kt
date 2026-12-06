package com.trindade.app.update

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import com.trindade.app.R
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Singleton
class ApkInstaller internal constructor(
    private val context: Context,
    private val permissionManager: InstallPermissionManager,
    private val rejectionFor: (File) -> ApkUpdateRejection?,
) {
    @Inject constructor(
        @ApplicationContext context: Context,
        permissionManager: InstallPermissionManager,
        verifier: ApkUpdateVerifier,
    ) : this(context, permissionManager, verifier::rejection)
    sealed interface InstallResult {
        data class Launched(val intent: Intent) : InstallResult
        data class PermissionRequired(val manageIntent: Intent) : InstallResult
        data class Error(val message: String) : InstallResult
    }

    /**
     * Builds the Intent to install an APK file using FileProvider.
     */
    fun createInstallIntent(apkFile: File): Intent {
        val authority = "${context.packageName}.fileprovider"
        val contentUri: Uri = FileProvider.getUriForFile(context, authority, apkFile)

        return Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(contentUri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    }

    /**
     * Abre el instalador del sistema en primer plano.
     *
     * La sesión de `PackageInstaller` con `USER_ACTION_NOT_REQUIRED` se resolvía por un broadcast, y desde Android
     * 12 el sistema bloquea el `startActivity` que ese receptor intentaba después: el viaje terminaba sin que el
     * operario viera nada. El toque en «Atualizar Agora» ya es una acción en primer plano, así que el instalador
     * se abre desde acá y la confirmación la muestra el propio sistema, que es donde el usuario la espera.
     */
    suspend fun installApk(apkFile: File): InstallResult {
        val rejection = withContext(Dispatchers.IO) {
            runCatching {
                val file = apkFile.canonicalFile
                val updatesDir = File(context.cacheDir, "updates").canonicalFile
                if (file.parentFile != updatesDir || !file.isFile || file.length() == 0L) {
                    ApkUpdateRejection.INVALID
                } else {
                    rejectionFor(file)
                }
            }.getOrElse { ApkUpdateRejection.INVALID }
        }
        if (rejection != null) {
            val reason = when (rejection) {
                ApkUpdateRejection.INVALID -> R.string.profile_update_invalid_apk
                ApkUpdateRejection.PACKAGE -> R.string.profile_update_wrong_package
                ApkUpdateRejection.SIGNATURE -> R.string.profile_update_wrong_signature
                ApkUpdateRejection.VERSION -> R.string.profile_update_not_newer
            }
            return InstallResult.Error(context.getString(reason))
        }

        if (!permissionManager.canRequestPackageInstalls()) {
            val manageIntent = permissionManager.createManageUnknownAppSourcesIntent().apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            runCatching { context.startActivity(manageIntent) }
            return InstallResult.PermissionRequired(manageIntent)
        }

        return try {
            val intent = createInstallIntent(apkFile)
            context.startActivity(intent)
            InstallResult.Launched(intent)
        } catch (e: Exception) {
            InstallResult.Error(e.message ?: "Erro ao disparar instalador")
        }
    }
}
