package com.dafeiyu.app;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // 附件菜单的「照片」改用系统照片选择器
        bridge.getWebView().setWebChromeClient(new AttachChromeClient(bridge));
    }
}
