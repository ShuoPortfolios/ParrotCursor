# 鸚鵡游標（Windows 桌面版）

三隻鸚鵡（金太陽、黃色月輪、塞內加爾，或三隻一起）跟著整個桌面的滑鼠走。

## 使用

執行安裝程式 `Parrot Cursor_0.2.0_x64-setup.exe`（裝在自己的帳號底下，不需要系統管理員），或直接執行 `ParrotCursor.exe`。工作列右下角會出現鸚鵡圖示：按右鍵可以換品種、開關叫聲、暫停、開設定或結束，連按兩下直接開設定。

| 滑鼠 | 鸚鵡 |
|---|---|
| 移動、快速甩遠 | 走過來、飛過來 |
| 左鍵 | 啄一下；按住拖曳會飛起來，用腳抓著游標搬運 |
| 右鍵、中鍵 | 啄一下 |
| 滾輪 | 跟著點頭 |
| Windows 忙碌中 | 歪著頭等 |
| 停住不動 | 理毛、互動，最後睡著 |

叫聲是程式即時合成的，沒有錄音檔。

設定存在 `%APPDATA%\app.parrotcursor.desktop\settings.json`。

從命令列結束：`ParrotCursor.exe --quit`。游標萬一沒有還原，執行 `ParrotCursor.exe --restore`，或重新登入 Windows。

## 建置

需要 Rust（msvc）、Visual Studio 的 C++ 工具、Windows SDK，以及 WebView2（Windows 11 內建）。

    cargo test
    npx @tauri-apps/cli build

執行檔在 `target/release`，安裝程式在 `target/release/bundle/nsis`。

## 結構

- `../prototype/{bird,motion,flock,view,voice}.js`：外型、動作與叫聲的唯一來源，`build.rs` 會複製到 `ui/engine`，請不要改那份複本。
- `ui/`：覆蓋畫面與設定視窗。
- `src/win.rs`：讀滑鼠（Raw Input，不攔截、不讀鍵盤）、換游標、擺放視窗。
- `src/main.rs`：系統匣、狀態、守護程序。
- `installer.nsh`：安裝與移除前先請執行中的程式自己結束，讓它還原游標。
