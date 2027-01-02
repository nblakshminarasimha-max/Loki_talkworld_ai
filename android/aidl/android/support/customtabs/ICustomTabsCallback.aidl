// The part of Chrome's Custom Tabs callback interface that this app uses.
// Names and transaction ids must match androidx.browser.
package android.support.customtabs;

import android.net.Uri;
import android.os.Bundle;

interface ICustomTabsCallback {
    oneway void onNavigationEvent(int navigationEvent, in Bundle extras) = 1;
    void extraCallback(String callbackName, in Bundle args) = 2;
    void onMessageChannelReady(in Bundle extras) = 3;
    void onPostMessage(String message, in Bundle extras) = 4;
    void onRelationshipValidationResult(int relation, in Uri origin, boolean result, in Bundle extras) = 5;
    Bundle extraCallbackWithResult(String callbackName, in Bundle args) = 6;
}
