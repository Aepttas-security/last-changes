package com.aepttas.shield;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;

/**
 * BlockedAppActivity
 * Full-screen lockout interstitial shown immediately when a blocked package
 * enters the foreground.
 */
public class BlockedAppActivity extends AppCompatActivity {
    public static final String EXTRA_BLOCKED_PACKAGE = "extra_blocked_package";
    public static final String EXTRA_BLOCKED_APP_NAME = "extra_blocked_app_name";
    public static final String EXTRA_LOCK_MODE = "extra_lock_mode";
    public static final String EXTRA_TITLE_OVERRIDE = "extra_title_override";
    public static final String EXTRA_DESC_OVERRIDE = "extra_desc_override";
    public static final String LOCK_MODE_APP = "app";
    public static final String LOCK_MODE_DEVICE = "device";
    public static final String ACTION_UNLOCK = "com.aepttas.shield.ACTION_DEVICE_UNLOCKED";

    private TextView titleView;
    private TextView appNameView;
    private TextView packageView;
    private TextView descView;
    private Button homeBtn;
    private String currentLockMode = LOCK_MODE_APP;

    private final BroadcastReceiver unlockReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (ACTION_UNLOCK.equals(intent != null ? intent.getAction() : null)) {
                finish();
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.parseColor("#0B1120"));
        int pad = dp(24);
        root.setPadding(pad, pad, pad, pad);

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setGravity(Gravity.CENTER_HORIZONTAL);
        int cardPad = dp(24);
        card.setPadding(cardPad, cardPad, cardPad, cardPad);
        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(Color.parseColor("#131C31"));
        cardBg.setCornerRadius(dp(18));
        cardBg.setStroke(dp(1), Color.parseColor("#EF4444"));
        card.setBackground(cardBg);

        TextView badge = new TextView(this);
        badge.setText("RESTRICTED");
        badge.setTextColor(Color.parseColor("#FCA5A5"));
        badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        badge.setTypeface(null, Typeface.BOLD);
        badge.setPadding(dp(14), dp(6), dp(14), dp(6));
        GradientDrawable badgeBg = new GradientDrawable();
        badgeBg.setColor(Color.parseColor("#3B1219"));
        badgeBg.setCornerRadius(dp(999));
        badge.setBackground(badgeBg);
        card.addView(badge);

        titleView = new TextView(this);
        titleView.setText("App Blocked by Parent");
        titleView.setTextColor(Color.WHITE);
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        titleView.setTypeface(null, Typeface.BOLD);
        titleView.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        titleLp.topMargin = dp(16);
        titleView.setLayoutParams(titleLp);
        card.addView(titleView);

        appNameView = new TextView(this);
        appNameView.setTextColor(Color.parseColor("#38BDF8"));
        appNameView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        appNameView.setTypeface(null, Typeface.BOLD);
        appNameView.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams appLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        appLp.topMargin = dp(10);
        appNameView.setLayoutParams(appLp);
        card.addView(appNameView);

        packageView = new TextView(this);
        packageView.setTextColor(Color.parseColor("#94A3B8"));
        packageView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        packageView.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams pkgLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        pkgLp.topMargin = dp(4);
        packageView.setLayoutParams(pkgLp);
        card.addView(packageView);

        descView = new TextView(this);
        descView.setText("This application is currently locked by your parent's safety policy. Contact your parent if you need temporary access.");
        descView.setTextColor(Color.parseColor("#CBD5E1"));
        descView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        descView.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams descLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        descLp.topMargin = dp(14);
        descView.setLayoutParams(descLp);
        card.addView(descView);

        homeBtn = new Button(this);
        homeBtn.setText("Return to Home Screen");
        homeBtn.setAllCaps(false);
        homeBtn.setTextColor(Color.WHITE);
        homeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        homeBtn.setTypeface(null, Typeface.BOLD);
        GradientDrawable btnBg = new GradientDrawable();
        btnBg.setColor(Color.parseColor("#6366F1"));
        btnBg.setCornerRadius(dp(12));
        homeBtn.setBackground(btnBg);
        homeBtn.setPadding(dp(20), dp(12), dp(20), dp(12));
        LinearLayout.LayoutParams btnLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        btnLp.topMargin = dp(22);
        homeBtn.setLayoutParams(btnLp);
        homeBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (LOCK_MODE_DEVICE.equals(currentLockMode)) {
                    Intent shieldIntent = new Intent(BlockedAppActivity.this, MainActivity.class);
                    shieldIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                    startActivity(shieldIntent);
                    finish();
                } else {
                    navigateHomeAndFinish();
                }
            }
        });
        card.addView(homeBtn);

        LinearLayout.LayoutParams cardLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        card.setLayoutParams(cardLp);
        root.addView(card);

        setContentView(root);
        bindIntentData(getIntent());

        IntentFilter filter = new IntentFilter(ACTION_UNLOCK);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(unlockReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(unlockReceiver, filter);
        }
    }

    @Override
    protected void onDestroy() {
        try {
            unregisterReceiver(unlockReceiver);
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        bindIntentData(intent);
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (LOCK_MODE_DEVICE.equals(currentLockMode)) {
            return;
        }
        navigateHomeAndFinish();
    }

    private void bindIntentData(Intent intent) {
        String pkg = intent != null ? intent.getStringExtra(EXTRA_BLOCKED_PACKAGE) : null;
        String appName = intent != null ? intent.getStringExtra(EXTRA_BLOCKED_APP_NAME) : null;
        String mode = intent != null ? intent.getStringExtra(EXTRA_LOCK_MODE) : null;
        String titleOverride = intent != null ? intent.getStringExtra(EXTRA_TITLE_OVERRIDE) : null;
        String descOverride = intent != null ? intent.getStringExtra(EXTRA_DESC_OVERRIDE) : null;
        currentLockMode = LOCK_MODE_DEVICE.equals(mode) ? LOCK_MODE_DEVICE : LOCK_MODE_APP;

        boolean isDevice = LOCK_MODE_DEVICE.equals(currentLockMode);
        if (titleView != null) {
            if (titleOverride != null && !titleOverride.isEmpty()) {
                titleView.setText(titleOverride);
            } else {
                titleView.setText(isDevice ? "Device Locked by Parent" : "App Blocked by Parent");
            }
        }
        if (descView != null) {
            if (descOverride != null && !descOverride.isEmpty()) {
                descView.setText(descOverride);
            } else {
                descView.setText(
                    isDevice
                        ? "This device has been remotely locked by your parent. Only emergency phone calls and AEPTTAS Shield SOS remain accessible until unlocked."
                        : "This application is currently locked by your parent's safety policy. Contact your parent if you need temporary access."
                );
            }
        }
        if (homeBtn != null) {
            homeBtn.setText(isDevice ? "Open AEPTTAS Shield" : "Return to Home Screen");
        }
        if (appNameView != null) {
            appNameView.setText(appName != null && !appName.isEmpty() ? appName : (isDevice ? "Remote Lock Active" : "Restricted App"));
        }
        if (packageView != null) {
            packageView.setText(pkg != null ? pkg : "");
        }
    }

    private void navigateHomeAndFinish() {
        Intent homeIntent = new Intent(Intent.ACTION_MAIN);
        homeIntent.addCategory(Intent.CATEGORY_HOME);
        homeIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(homeIntent);
        finish();
    }

    private int dp(int value) {
        return (int) TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value,
            getResources().getDisplayMetrics()
        );
    }
}
