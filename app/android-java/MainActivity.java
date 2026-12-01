package com.kiiwoom8.chwisik;

import android.os.Bundle;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

/* Replaces the MainActivity that `npx cap add android` generates (android.yml copies app/android-java/ over it).
   Adds the self-update check (Updater.java, docs/DEVNOTES.md → App → Updates) and 캡처방지:
   FLAG_SECURE makes screenshots and screen recordings black and hides the app in the recent-apps list. */
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onResume() {
        super.onResume();
        Updater.onResume(this);
    }

    @Override
    public void onPause() {
        Updater.onPause(this);
        super.onPause();
    }
}
