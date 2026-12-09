package com.dafeiyu.app;

import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

/**
 * 远程操控：DSH 工作台嵌在页面的框（iframe）里，地址是用户自己部署的中转。
 * Capacitor 默认把不是本应用的地址交给系统浏览器打开，这只应该用于整页跳转；
 * 框里的页面照常在框里加载。整页跳转仍按 Capacitor 原来的规则处理。
 */
public class RemoteFrameWebViewClient extends BridgeWebViewClient {

    public RemoteFrameWebViewClient(Bridge bridge) {
        super(bridge);
    }

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        if (!request.isForMainFrame()) {
            String scheme = request.getUrl().getScheme();
            if ("https".equals(scheme) || "http".equals(scheme)) {
                return false;
            }
        }
        return super.shouldOverrideUrlLoading(view, request);
    }
}
