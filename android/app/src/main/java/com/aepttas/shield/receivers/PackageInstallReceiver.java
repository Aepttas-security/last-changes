package com.aepttas.shield.receivers;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;

import java.util.Collections;
import java.util.HashSet;
import java.util.Set;

/**
 * PackageInstallReceiver
 * Intercepts newly installed Android applications (`ACTION_PACKAGE_ADDED` where
 * `EXTRA_REPLACING` is false) and immediately quarantines them in `aepttas_prefs`
 * (`pending_packages` & `pending_upload_packages`) before the child can open them.
 */
public class PackageInstallReceiver extends BroadcastReceiver {
    public static final String PREFS_NAME = "aepttas_prefs";
    public static final String KEY_PENDING_PACKAGES = "pending_packages";
    public static final String KEY_PENDING_UPLOAD_PACKAGES = "pending_upload_packages";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null || !Intent.ACTION_PACKAGE_ADDED.equals(intent.getAction())) {
            return;
        }
        if (intent.getBooleanExtra(Intent.EXTRA_REPLACING, false)) {
            return;
        }

        Uri data = intent.getData();
        String packageName = data != null ? data.getSchemeSpecificPart() : null;
        if (packageName == null) {
            return;
        }
        packageName = packageName.trim();
        if (packageName.isEmpty() || packageName.equals(context.getPackageName())) {
            return;
        }

        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);

        Set<String> pending = new HashSet<>(prefs.getStringSet(KEY_PENDING_PACKAGES, Collections.emptySet()));
        pending.add(packageName);

        Set<String> upload = new HashSet<>(prefs.getStringSet(KEY_PENDING_UPLOAD_PACKAGES, Collections.emptySet()));
        upload.add(packageName);

        prefs.edit()
            .putStringSet(KEY_PENDING_PACKAGES, pending)
            .putStringSet(KEY_PENDING_UPLOAD_PACKAGES, upload)
            .apply();
    }
}
