package com.trindade.app.update

import android.content.Context
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import javax.inject.Inject

class ApkUpdateVerifier @Inject constructor(@ApplicationContext private val context: Context) {
    // Keep API 26–27 working with the original signing API. API 28+ uses current APK signers,
    // not a subset of the historical signers. A signing-key rotation is a separate rollout.
    @Suppress("DEPRECATION")
    internal fun rejection(file: File): ApkUpdateRejection? {
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            PackageManager.GET_SIGNATURES
        }
        val pm = context.packageManager
        return rejectApkUpdate(
            installed = pm.getPackageInfo(context.packageName, flags).toUpdateIdentity(),
            candidate = pm.getPackageArchiveInfo(file.path, flags)?.toUpdateIdentity(),
        )
    }

    @Suppress("DEPRECATION")
    private fun PackageInfo.toUpdateIdentity(): ApkUpdateIdentity {
        val modern = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
        val apkSigners = if (modern) signingInfo?.apkContentsSigners else signatures
        return ApkUpdateIdentity(
            packageName = packageName.orEmpty(),
            versionCode = if (modern) longVersionCode else versionCode.toLong(),
            signers = apkSigners?.map { it.toCharsString() }?.toSet().orEmpty(),
        )
    }
}
