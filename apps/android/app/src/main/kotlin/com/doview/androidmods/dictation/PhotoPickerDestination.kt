package com.doview.androidmods.dictation

internal fun isAndroidPhotoPicker(pkg: String?) =
    pkg == "com.google.android.photopicker" || pkg == "com.android.photopicker"

internal fun canAcceptPickerDraft(pkg: String?, ownPackage: String, locked: Boolean, password: Boolean) =
    !locked && !password && pkg != null && pkg != ownPackage && !isAndroidPhotoPicker(pkg)
