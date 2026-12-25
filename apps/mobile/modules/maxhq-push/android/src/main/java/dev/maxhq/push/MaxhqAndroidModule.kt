// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

package dev.maxhq.push

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * What the Android app needs from the system beyond what Expo's modules
 * give: handing a file to another app, handing a downloaded APK to the
 * installer, time to run off the screen, how a picked video looks, and the
 * PDF view. The iPhone has these from its own share sheet, background tasks,
 * web view and media module, so this module is Android's only. It sits in the
 * push module, which is already the app's Android-only native code.
 */
class MaxhqAndroidModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("MaxhqAndroid")

    // The system's share sheet with the file at a content URI, which the
    // app that's picked may read. `title` heads the sheet.
    Function("share") { uri: String, mime: String, title: String ->
      val file = Uri.parse(uri)
      val send =
        Intent(Intent.ACTION_SEND).apply {
          type = mime
          putExtra(Intent.EXTRA_STREAM, file)
          // The clip carries the read grant through the chooser to the app picked.
          clipData = ClipData.newRawUri(null, file)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
      appContext.throwingActivity.startActivity(Intent.createChooser(send, title))
    }

    // Whether this build may hand an APK to the installer. Only the APK
    // from GitHub Releases asks for the permission; Google Play's build
    // doesn't, and updates through Play.
    Function("requestsInstalls") { requestsInstalls(context) }

    // Opens the system's installer on the APK at a content URI. Android
    // asks first whether MaxHQ may install apps, the first time, and then
    // shows what the APK is before it installs over this app.
    Function("install") { uri: String ->
      val open =
        Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(Uri.parse(uri), APK)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
      try {
        context.startActivity(open)
      } catch (error: ActivityNotFoundException) {
        throw NoInstallerException(error)
      }
    }

    // The length of the video at a path in milliseconds, and its poster as
    // a data URL, within `edge` pixels either way.
    AsyncFunction("videoLook") { path: String, edge: Double -> videoLook(path, edge.toInt()) }

    // Keeps the app's JavaScript running once it leaves the screen, until
    // the app ends the task.
    Function("hold") { HoldTask.start(context) }

    View(PdfView::class) {
      Events("onError")
      Prop("source") { view: PdfView, source: String -> view.open(source) }
      OnViewDestroys { view -> view.close() }
    }
  }

  private class NoInstallerException(cause: Throwable) :
    CodedException("No app on this phone installs APKs.", cause)

  companion object {
    private const val APK = "application/vnd.android.package-archive"

    @Suppress("DEPRECATION")
    internal fun requestsInstalls(context: Context): Boolean {
      val info =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          context.packageManager.getPackageInfo(
            context.packageName,
            PackageManager.PackageInfoFlags.of(PackageManager.GET_PERMISSIONS.toLong()),
          )
        } else {
          context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS)
        }
      return info.requestedPermissions?.contains(Manifest.permission.REQUEST_INSTALL_PACKAGES) == true
    }
  }
}
