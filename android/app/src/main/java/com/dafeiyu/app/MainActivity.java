package com.dafeiyu.app;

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
    /** 开屏图至少显示的时长 */
    private static final long MIN_VISIBLE_MS = 1200;
    /** 网页一直没有通知就绪（例如脚本出错）时，最多显示的时长；慢的设备上网页可能要七八秒才就绪 */
    private static final long MAX_VISIBLE_MS = 15000;
    private static final long FADE_MS = 300;
    /** 开屏插画与网页共用同一个文件（cap sync 复制到 assets/public） */
    private static final String SPLASH_ASSET = "public/artwork/splash.webp";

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
     * 开屏层：系统启动画面（图标）之后，铺满全屏显示开屏插画，盖住 WebView 加载与应用初始化的过程，
     * 网页就绪后由 SplashPlugin.hide() 淡出。插画居中裁切铺满，与 iPhone 网页应用的开屏图一致。
     */
    private void showSplash() {
        Bitmap bitmap;
        try (InputStream input = getAssets().open(SPLASH_ASSET)) {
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

    /** 网页已就绪：满最短显示时长后淡出开屏层 */
    void hideSplash() {
        handler.post(() -> {
            long elapsed = SystemClock.elapsedRealtime() - splashShownAt;
            Log.i(TAG, "web ready after " + elapsed + " ms");
            if (splash == null) {
                return;
            }
            long remaining = Math.max(0, MIN_VISIBLE_MS - elapsed);
            handler.postDelayed(() -> removeSplash("web"), remaining);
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
