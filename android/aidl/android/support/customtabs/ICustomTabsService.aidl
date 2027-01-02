// The part of Chrome's Custom Tabs service interface that this app uses.
// Names and transaction ids must match androidx.browser.
package android.support.customtabs;

import android.support.customtabs.ICustomTabsCallback;

interface ICustomTabsService {
    boolean warmup(long flags) = 1;
    boolean newSession(in ICustomTabsCallback callback) = 2;
}
