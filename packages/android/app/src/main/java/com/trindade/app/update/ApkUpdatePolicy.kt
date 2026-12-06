package com.trindade.app.update

internal data class ApkUpdateIdentity(
    val packageName: String,
    val versionCode: Long,
    val signers: Set<String>,
)

internal enum class ApkUpdateRejection { INVALID, PACKAGE, SIGNATURE, VERSION }

internal fun rejectApkUpdate(
    installed: ApkUpdateIdentity?,
    candidate: ApkUpdateIdentity?,
): ApkUpdateRejection? {
    if (installed == null || candidate == null) return ApkUpdateRejection.INVALID
    if (candidate.packageName != installed.packageName) return ApkUpdateRejection.PACKAGE
    if (installed.signers.isEmpty() || candidate.signers != installed.signers) return ApkUpdateRejection.SIGNATURE
    if (candidate.versionCode <= installed.versionCode) return ApkUpdateRejection.VERSION
    return null
}
