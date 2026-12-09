package com.dafeiyu.app;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 网页开屏层画出来后调用 DafeiyuSplash.hide()，收起 MainActivity 的原生开屏层（src/index.html、src/app/splash.ts） */
@CapacitorPlugin(name = "DafeiyuSplash")
public class SplashPlugin extends Plugin {

    @PluginMethod
    public void hide(PluginCall call) {
        if (getActivity() instanceof MainActivity) {
            ((MainActivity) getActivity()).hideSplash();
        }
        call.resolve();
    }
}
