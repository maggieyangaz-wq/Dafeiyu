package com.dafeiyu.app;

import android.net.Uri;
import android.util.Log;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.PickVisualMediaRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;
import java.util.List;

/**
 * 网页里附件菜单的「照片」（只收图片、不拍照的文件选择框）改用系统照片选择器：
 * 直接按相册浏览照片，不用先进文件管理器，也不需要存储权限。
 * 「拍照」（带 capture）和「文件」仍交给 Capacitor 原来的处理：拍照打开相机，文件打开文件管理器。
 * 必须在 Activity 进入 STARTED 之前创建（结果回调要在那之前注册），即在 onCreate 里。
 */
public class AttachChromeClient extends BridgeWebChromeClient {

    private static final String TAG = "DafeiyuAttach";

    private final ActivityResultLauncher<PickVisualMediaRequest> photoPicker;
    private ValueCallback<Uri[]> pendingPhotos;

    public AttachChromeClient(Bridge bridge) {
        super(bridge);
        photoPicker = bridge.registerForActivityResult(new ActivityResultContracts.PickMultipleVisualMedia(), this::onPhotosPicked);
    }

    @Override
    public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
        if (!fileChooserParams.isCaptureEnabled() && onlyImages(fileChooserParams.getAcceptTypes())) {
            if (pendingPhotos != null) {
                pendingPhotos.onReceiveValue(null);
            }
            pendingPhotos = filePathCallback;
            try {
                photoPicker.launch(
                    new PickVisualMediaRequest.Builder().setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly.INSTANCE).build()
                );
                Log.i(TAG, "photo picker opened");
                return true;
            } catch (RuntimeException error) {
                Log.w(TAG, "photo picker unavailable, using the default chooser", error);
                pendingPhotos = null;
            }
        }
        return super.onShowFileChooser(webView, filePathCallback, fileChooserParams);
    }

    private void onPhotosPicked(List<Uri> uris) {
        ValueCallback<Uri[]> callback = pendingPhotos;
        pendingPhotos = null;
        Log.i(TAG, "photo picker returned " + uris.size());
        if (callback != null) {
            callback.onReceiveValue(uris.isEmpty() ? null : uris.toArray(new Uri[0]));
        }
    }

    private static boolean onlyImages(String[] types) {
        if (types == null || types.length == 0) {
            return false;
        }
        for (String type : types) {
            if (!"image/*".equals(type)) {
                return false;
            }
        }
        return true;
    }
}
