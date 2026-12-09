package com.dafeiyu.app;

import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageView;
import androidx.activity.EdgeToEdge;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import java.io.InputStream;

public class MainActivity extends BridgeActivity {

    private static final String TAG = "DafeiyuSplash";
    /** 网页一直没有接手（例如脚本出错）时，最多显示的时长；慢的设备上网页可能要七八秒才就绪 */
    private static final long MAX_VISIBLE_MS = 15000;
    /** 交给网页开屏层时的淡出时长：两边是同一张图，短一点即可 */
    private static final long FADE_MS = 150;
    /** 开屏静态图与网页共用同一个文件（cap sync 复制到 assets/public），也是开屏动画的第一帧 */
    private static final String SPLASH_ASSET = "public/artwork/splash.webp";
    private static final String SPLASH_ASSET_LANDSCAPE = "public/artwork/splash-landscape.webp";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private ImageView splash;
    private long splashShownAt;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SplashPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // 附件菜单的「照片」改用系统照片选择器
        bridge.getWebView().setWebChromeClient(new AttachChromeClient(bridge));
        // 远程操控：嵌在页面里的 DSH 工作台（中转地址）在框里加载，不跳到系统浏览器
        bridge.setWebViewClient(new RemoteFrameWebViewClient(bridge));
        showSplash();
    }

    /**
     * 开屏层：系统启动画面（图标）之后，铺满全屏显示开屏静态图（竖屏竖版、横屏横版），盖住 WebView 加载的过程。
     * 网页里的开屏层（index.html，同一张图居中裁切铺满）画出来后由 SplashPlugin.hide() 收起，
     * 之后由网页播放开屏动画，应用就绪后淡出。
     */
    private void showSplash() {
        boolean landscape = getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;
        Bitmap bitmap;
        try (InputStream input = getAssets().open(landscape ? SPLASH_ASSET_LANDSCAPE : SPLASH_ASSET)) {
            bitmap = BitmapFactory.decodeStream(input);
        } catch (Exception error) {
            Log.w(TAG, "splash image unavailable", error);
            return;
        }
        if (bitmap == null) {
            return;
        }
        splash = new ImageView(this);
        splash.setImageBitmap(bitmap);
        splash.setScaleType(ImageView.ScaleType.CENTER_CROP);
        splash.setBackgroundColor(ContextCompat.getColor(this, R.color.splash_background));
        // 纯装饰：不进入无障碍树，开屏期间拦截触摸
        splash.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        splash.setClickable(true);
        addContentView(
            splash,
            new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        );
        splashShownAt = SystemClock.elapsedRealtime();
        Log.i(TAG, "shown");
        handler.postDelayed(() -> removeSplash("timeout"), MAX_VISIBLE_MS);
    }

    /** 网页开屏层已经画出来（或应用已就绪）：交给网页，淡出原生开屏层 */
    void hideSplash() {
        handler.post(() -> {
            if (splash == null) {
                return;
            }
            Log.i(TAG, "web ready after " + (SystemClock.elapsedRealtime() - splashShownAt) + " ms");
            removeSplash("web");
        });
    }

    private void removeSplash(String reason) {
        final ImageView view = splash;
        if (view == null) {
            return;
        }
        splash = null;
        handler.removeCallbacksAndMessages(null);
        Log.i(TAG, "hidden by " + reason + " after " + (SystemClock.elapsedRealtime() - splashShownAt) + " ms");
        view.setClickable(false);
        view
            .animate()
            .alpha(0f)
            .setDuration(FADE_MS)
            .withEndAction(() -> {
                ViewGroup parent = (ViewGroup) view.getParent();
                if (parent != null) {
                    parent.removeView(view);
                }
                view.setImageDrawable(null);
            })
            .start();
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
