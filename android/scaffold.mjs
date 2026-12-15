/** 生成 Android 工程骨架文件 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'D:\\AiSpace\\DSH\\android-app';
const files = {
  'AndroidManifest.xml': `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="com.shanxitrip.app">

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />

    <application
        android:label="@string/app_name"
        android:icon="@mipmap/ic_launcher"
        android:roundIcon="@mipmap/ic_launcher"
        android:theme="@style/AppTheme"
        android:allowBackup="true"
        android:supportsRtl="true">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:configChanges="orientation|screenSize|screenLayout|keyboardHidden"
            android:windowSoftInputMode="adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`,
  'res/values/strings.xml': `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">行程集</string>
    <string name="splash_sub">旅行计划 · 随时修改</string>
    <string name="offline_title">网络不太顺畅</string>
    <string name="offline_sub">检查一下网络，然后重试</string>
    <string name="retry">重新加载</string>
</resources>
`,
  'res/values/colors.xml': `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="paper">#F5EFE4</color>
    <color name="ink">#1B1917</color>
    <color name="ink3">#6E6A63</color>
    <color name="cinnabar">#B23A2E</color>
    <color name="gold">#B08A4F</color>
</resources>
`,
  'res/values/styles.xml': `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme" parent="android:Theme.Material.Light.NoActionBar">
        <item name="android:windowBackground">@color/paper</item>
        <item name="android:statusBarColor">@color/paper</item>
        <item name="android:navigationBarColor">@color/paper</item>
        <item name="android:windowLightStatusBar">true</item>
    </style>
</resources>
`,
  'res/layout/activity_main.xml': `<?xml version="1.0" encoding="utf-8"?>
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@color/paper">

    <WebView
        android:id="@+id/web"
        android:layout_width="match_parent"
        android:layout_height="match_parent" />

    <ProgressBar
        android:id="@+id/progress"
        style="?android:attr/progressBarStyleHorizontal"
        android:layout_width="match_parent"
        android:layout_height="3dp"
        android:progressTint="@color/cinnabar"
        android:progressBackgroundTint="@color/paper"
        android:visibility="gone" />

    <LinearLayout
        android:id="@+id/splash"
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:orientation="vertical"
        android:gravity="center"
        android:background="@color/paper">
        <TextView
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:text="行程集"
            android:textSize="34sp"
            android:letterSpacing="0.08"
            android:textColor="@color/ink"
            android:fontFamily="serif" />
        <TextView
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:layout_marginTop="10dp"
            android:text="@string/splash_sub"
            android:textSize="13sp"
            android:textColor="@color/ink3" />
        <ProgressBar
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:layout_marginTop="28dp"
            android:indeterminateTint="@color/cinnabar" />
    </LinearLayout>

    <LinearLayout
        android:id="@+id/errorView"
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:orientation="vertical"
        android:gravity="center"
        android:background="@color/paper"
        android:visibility="gone">
        <TextView
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:text="@string/offline_title"
            android:textSize="18sp"
            android:textColor="@color/ink" />
        <TextView
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:layout_marginTop="8dp"
            android:text="@string/offline_sub"
            android:textSize="13sp"
            android:textColor="@color/ink3" />
        <Button
            android:id="@+id/retryBtn"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:layout_marginTop="22dp"
            android:text="@string/retry"
            android:backgroundTint="@color/ink"
            android:textColor="@color/paper" />
    </LinearLayout>
</FrameLayout>
`,
  'res/drawable/ic_launcher_foreground.xml': `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path
        android:fillColor="#1B1917"
        android:pathData="M54,30 C44,30 36,38 36,48 C36,61 54,78 54,78 C54,78 72,61 72,48 C72,38 64,30 54,30 Z" />
    <path
        android:fillColor="#F5EFE4"
        android:pathData="M54,40 C49.5,40 46,43.5 46,48 C46,53.5 54,61 54,61 C54,61 62,53.5 62,48 C62,43.5 58.5,40 54,40 Z" />
    <path
        android:fillColor="#B23A2E"
        android:pathData="M54,44.5 C52,44.5 50.5,46 50.5,48 C50.5,50.3 54,54 54,54 C54,54 57.5,50.3 57.5,48 C57.5,46 56,44.5 54,44.5 Z" />
    <path
        android:strokeColor="#B08A4F"
        android:strokeWidth="3"
        android:strokeLineCap="round"
        android:pathData="M30,84 L44,78 L58,82 L78,72" />
</vector>
`,
  'res/mipmap-anydpi-v26/ic_launcher.xml': `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/paper" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
`,
  'java/com/shanxitrip/app/MainActivity.java': `package com.shanxitrip.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.ProgressBar;

public class MainActivity extends Activity {
    private static final String HOME = "https://shanxi-trip-web.lishulin187.workers.dev/";
    private static final String HOST = "shanxi-trip-web.lishulin187.workers.dev";

    private WebView web;
    private View splash;
    private View errorView;
    private ProgressBar progress;
    private boolean firstLoad = true;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_main);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        web = findViewById(R.id.web);
        splash = findViewById(R.id.splash);
        errorView = findViewById(R.id.errorView);
        progress = findViewById(R.id.progress);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUserAgentString(s.getUserAgentString() + " ShanxiTripApp/1.0");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleUrl(url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (firstLoad) { firstLoad = false; splash.setVisibility(View.GONE); }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) {
                    errorView.setVisibility(View.VISIBLE);
                    splash.setVisibility(View.GONE);
                }
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress >= 100) {
                    progress.setVisibility(View.GONE);
                } else {
                    progress.setVisibility(View.VISIBLE);
                    progress.setProgress(newProgress);
                }
            }
        });

        findViewById(R.id.retryBtn).setOnClickListener(v -> {
            errorView.setVisibility(View.GONE);
            web.loadUrl(HOME);
        });

        web.loadUrl(HOME);
    }

    private boolean handleUrl(String url) {
        if (url == null) return false;
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme();
        if (scheme == null) return false;
        if (scheme.startsWith("geo") || scheme.startsWith("amapuri") || scheme.startsWith("baidumap")) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception ignored) { }
            return true;
        }
        if ((scheme.startsWith("http") || scheme.startsWith("https"))
                && uri.getHost() != null && !uri.getHost().equals(HOST)) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception ignored) { }
            return true;
        }
        return false;
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && web != null && web.canGoBack()) {
            web.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }
}
`
};

for (const [rel, content] of Object.entries(files)) {
  const p = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, 'utf8');
  console.log('write', rel);
}
