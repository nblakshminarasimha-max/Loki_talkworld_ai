package com.talkworld.ai;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.RemoteException;
import android.support.customtabs.ICustomTabsCallback;
import android.support.customtabs.ICustomTabsService;
import android.widget.Toast;
import java.util.ArrayList;
import java.util.List;

/**
 * Opens TalkWorld AI as a Trusted Web Activity (full screen, no address bar once the
 * site's assetlinks.json names this app). Falls back to the normal browser.
 */
public class LauncherActivity extends Activity {
    private static final String HOST = "talkworld-ai-zmo0.onrender.com";
    private static final String START = "https://" + HOST + "/meet";
    private static final String SERVICE = "android.support.customtabs.action.CustomTabsService";
    private static final int BACKGROUND = 0xFF060A18;
    private static final long TIMEOUT_MS = 5000;

    private final Handler handler = new Handler();
    private ServiceConnection connection;
    private Runnable timeout;
    private boolean opened;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (state != null && state.getBoolean("opened")) {
            finish();
            return;
        }
        final Uri url = target(getIntent());
        final String provider = provider();
        if (provider == null) {
            openInBrowser(url);
            return;
        }
        timeout = new Runnable() {
            @Override
            public void run() {
                if (!opened) openInBrowser(url);
            }
        };
        connection = new ServiceConnection() {
            @Override
            public void onServiceConnected(ComponentName name, IBinder binder) {
                if (opened || isFinishing()) return;
                handler.removeCallbacks(timeout);
                try {
                    ICustomTabsService service = ICustomTabsService.Stub.asInterface(binder);
                    ICustomTabsCallback.Stub callback = new Callback();
                    service.warmup(0);
                    if (service.newSession(callback)) {
                        openAsApp(provider, url, callback.asBinder());
                        return;
                    }
                } catch (RemoteException e) {
                    // The browser went away; use the fallback below.
                } catch (RuntimeException e) {
                    // The browser refused the session or the launch.
                }
                openInBrowser(url);
            }

            @Override
            public void onServiceDisconnected(ComponentName name) {
                // Nothing to do: the page stays open in the browser.
            }
        };
        Intent bind = new Intent(SERVICE);
        bind.setPackage(provider);
        boolean bound;
        try {
            bound = bindService(bind, connection, Context.BIND_AUTO_CREATE | Context.BIND_WAIVE_PRIORITY);
        } catch (SecurityException e) {
            bound = false;
        }
        if (bound) handler.postDelayed(timeout, TIMEOUT_MS);
        else openInBrowser(url);
    }

    /** Only links of our own site are opened; anything else starts the home screen. */
    private static Uri target(Intent intent) {
        Uri data = intent == null ? null : intent.getData();
        if (data != null && "https".equals(data.getScheme()) && HOST.equals(data.getHost())) return data;
        return Uri.parse(START);
    }

    /** Chrome first, then any other browser that offers Custom Tabs. */
    private String provider() {
        List<String> found = new ArrayList<String>();
        for (ResolveInfo info : getPackageManager().queryIntentServices(new Intent(SERVICE), 0)) {
            if (info.serviceInfo != null) found.add(info.serviceInfo.packageName);
        }
        String[] preferred = {"com.android.chrome", "com.chrome.beta", "com.chrome.dev"};
        for (String name : preferred) {
            if (found.contains(name)) return name;
        }
        return found.isEmpty() ? null : found.get(0);
    }

    private void openAsApp(String provider, Uri url, IBinder session) {
        Intent intent = new Intent(Intent.ACTION_VIEW, url);
        intent.setPackage(provider);
        Bundle extras = new Bundle();
        extras.putBinder("android.support.customtabs.extra.SESSION", session);
        intent.putExtras(extras);
        intent.putExtra("android.support.customtabs.extra.LAUNCH_AS_TRUSTED_WEB_ACTIVITY", true);
        intent.putExtra("android.support.customtabs.extra.TOOLBAR_COLOR", BACKGROUND);
        intent.putExtra("androidx.browser.customtabs.extra.NAVIGATION_BAR_COLOR", BACKGROUND);
        opened = true;
        startActivity(intent);
    }

    /** A named browser is used so that our own link filter cannot catch the link again. */
    private void openInBrowser(Uri url) {
        opened = true;
        Intent probe = new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com"));
        probe.addCategory(Intent.CATEGORY_BROWSABLE);
        for (ResolveInfo info : getPackageManager().queryIntentActivities(probe, 0)) {
            if (info.activityInfo == null || getPackageName().equals(info.activityInfo.packageName)) continue;
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, url);
                intent.setPackage(info.activityInfo.packageName);
                startActivity(intent);
                finish();
                return;
            } catch (RuntimeException e) {
                // Try the next browser.
            }
        }
        Toast.makeText(this, "Please install Google Chrome to use TalkWorld AI", Toast.LENGTH_LONG).show();
        finish();
    }

    @Override
    protected void onRestart() {
        super.onRestart();
        // The user came back from the browser: close instead of showing the splash again.
        if (opened) finish();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putBoolean("opened", opened);
    }

    @Override
    protected void onDestroy() {
        if (timeout != null) handler.removeCallbacks(timeout);
        if (connection != null) {
            try {
                unbindService(connection);
            } catch (IllegalArgumentException e) {
                // It was never bound.
            }
        }
        super.onDestroy();
    }

    private static final class Callback extends ICustomTabsCallback.Stub {
        @Override public void onNavigationEvent(int event, Bundle extras) { }
        @Override public void extraCallback(String name, Bundle args) { }
        @Override public void onMessageChannelReady(Bundle extras) { }
        @Override public void onPostMessage(String message, Bundle extras) { }
        @Override public void onRelationshipValidationResult(int relation, Uri origin, boolean result, Bundle extras) { }
        @Override public Bundle extraCallbackWithResult(String name, Bundle args) { return null; }
    }
}
