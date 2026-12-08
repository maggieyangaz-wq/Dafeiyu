; 大肥鱼 Windows 安装程序自定义（electron-builder 的 nsis.include，与默认模板一起编译）
;
; 安装向导：选择安装位置 → 安装 → 完成（可勾选“运行大肥鱼”）
;   - 只为当前用户安装，不需要管理员权限，跳过“为所有用户 / 仅为我”页面
;   - 默认位置 %LOCALAPPDATA%\Programs\dafeiyu，可以改到任意有写入权限的文件夹（例如 D 盘）；
;     所选文件夹名里没有 dafeiyu 时会自动加一层 dafeiyu 子文件夹（electron-builder 的规则，避免卸载时删掉整个文件夹）
;   - 不允许选择 C:\Program Files、C:\Windows 等需要管理员权限的系统文件夹（会写入失败）
;   - 已安装过时默认沿用原来的位置；改到新位置时会先卸载旧位置的程序（聊天记录等数据不在安装目录里，不受影响）
;
; 静默安装（/S）与应用内升级（/S --updated --force-run）不显示任何页面，自动沿用已安装的位置；
; 也可以用 /S /D=完整路径 指定位置（/D= 必须是最后一个参数，路径不加引号）。

; 只为当前用户安装：安装模式页面的 pre 函数里直接选“仅为我”并跳过页面
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; 选择安装位置页面上方的说明（文字在 customHeader 中按语言定义）
!define MUI_DIRECTORYPAGE_TEXT_TOP "$(dfyDirectoryHint)"

; customHeader 在语言加载之后插入，可以使用 ${LANG_*} 与 UAC.nsh
!macro customHeader
  !ifndef BUILD_UNINSTALLER
    LangString dfyDirectoryHint ${LANG_SIMPCHINESE} "大肥鱼将安装到下面的文件夹，只为当前用户安装，不需要管理员权限。$\r$\n$\r$\n要安装到其他位置（例如 D 盘），请点击“浏览”选择文件夹。不能选择 C:\Program Files、C:\Windows 等需要管理员权限的系统文件夹。"
    LangString dfyDirectoryHint ${LANG_ENGLISH} "Dafeiyu will be installed for the current user in the following folder. No administrator rights are needed.$\r$\n$\r$\nTo install it somewhere else (for example, drive D:), click Browse and choose a folder. System folders that need administrator rights, such as C:\Program Files or C:\Windows, cannot be used."

    ; $R1 = 上级目录；如果 $INSTDIR 就是它或在它里面，$R0 = 1
    Function dfyIsUnder
      Push $R2
      Push $R3
      StrCpy $R0 0
      StrLen $R2 $R1
      ${If} $R2 > 0
        StrCpy $R3 $INSTDIR $R2
        ; NSIS 的字符串比较不区分大小写
        ${If} $R3 == $R1
          StrCpy $R3 $INSTDIR 1 $R2
          ${If} $R3 == ""
          ${OrIf} $R3 == "\"
            StrCpy $R0 1
          ${EndIf}
        ${EndIf}
      ${EndIf}
      Pop $R3
      Pop $R2
    FunctionEnd

    ; 选择安装位置页面每次修改路径时调用；Abort 会禁用“安装”按钮
    Function .onVerifyInstDir
      ${If} ${UAC_IsAdmin}
        Return
      ${EndIf}
      Push $R0
      Push $R1
      StrCpy $R1 $PROGRAMFILES
      Call dfyIsUnder
      ${If} $R0 == 0
        StrCpy $R1 $PROGRAMFILES64
        Call dfyIsUnder
      ${EndIf}
      ${If} $R0 == 0
        StrCpy $R1 $WINDIR
        Call dfyIsUnder
      ${EndIf}
      ${If} $R0 == 1
        Pop $R1
        Pop $R0
        Abort
      ${EndIf}
      Pop $R1
      Pop $R0
    FunctionEnd
  !endif
!macroend
