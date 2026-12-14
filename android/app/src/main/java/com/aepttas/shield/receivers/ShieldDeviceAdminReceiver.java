package com.aepttas.shield.receivers;

import android.app.admin.DeviceAdminReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * ShieldDeviceAdminReceiver
 * Device admin / optional Device Owner receiver supporting OS-level
 * application hiding and Play Store install restrictions when provisioned.
 */
public class ShieldDeviceAdminReceiver extends DeviceAdminReceiver {
    @Override
    public void onEnabled(Context context, Intent intent) {
        super.onEnabled(context, intent);
    }

    @Override
    public void onDisabled(Context context, Intent intent) {
        super.onDisabled(context, intent);
    }
}
