//! 鸚鵡游標：讓鸚鵡跟著整個 Windows 桌面的滑鼠。
//!
//!   overlay   透明、點得穿的視窗，鋪滿所有螢幕，鳥畫在這裡
//!   settings  設定視窗，從系統匣打開
//!   --guard   同一個執行檔的另一種用法：主程式一結束就還原游標
#![windows_subsystem = "windows"]

mod settings;
mod win;

use settings::{Settings, CASTS};
use std::{
    path::PathBuf,
    sync::{Mutex, MutexGuard},
};
use tauri::{
    menu::{CheckMenuItem, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, Wry,
};

struct Shared {
    file: PathBuf,
    settings: Settings,
    paused: bool,
    fullscreen: bool,
    /// 目前是否正在顯示、是否已換成圓點；狀態有變才動手
    shown: bool,
    dotted: bool,
    /// 守護程序已經在看著了（第一次換游標前才啟動）
    guarded: bool,
    /// 圓點連續幾次檢查都被換掉；太多次表示有別的程式在搶
    lost: u32,
}
type Store = Mutex<Shared>;

struct TrayItems {
    casts: Vec<CheckMenuItem<Wry>>,
    pause: CheckMenuItem<Wry>,
    sound: CheckMenuItem<Wry>,
}

fn lock(store: &Store) -> MutexGuard<'_, Shared> {
    store.lock().unwrap_or_else(|e| e.into_inner())
}

fn overlay(app: &AppHandle) -> Option<*mut std::ffi::c_void> {
    app.get_webview_window("overlay").and_then(|w| w.hwnd().ok()).map(|h| h.0 as _)
}

fn start_guard() -> bool {
    let started = std::env::current_exe().and_then(|exe| std::process::Command::new(exe).args(["--guard", &std::process::id().to_string()]).spawn());
    if let Err(e) = &started {
        eprintln!("無法啟動守護程序，游標維持原樣：{e}");
    }
    started.is_ok()
}

/// 讓視窗、游標、選單都符合目前的狀態
fn apply(app: &AppHandle) {
    let store = app.state::<Store>();
    let (settings, paused) = {
        let mut s = lock(&store);
        let show = !s.paused && !(s.fullscreen && s.settings.hide_fullscreen);
        if show != s.shown {
            s.shown = show;
            win::LISTEN.store(show, std::sync::atomic::Ordering::Relaxed);
            if let Some(hwnd) = overlay(app) {
                win::show_overlay(hwnd, show);
            }
        }
        let dot = show && s.settings.dot;
        if dot != s.dotted {
            // 先有守護程序才可以動游標；從沒換過就完全不碰，免得打亂別的程式
            s.guarded = s.guarded || start_guard();
            if s.guarded {
                s.dotted = dot;
                s.lost = 0;
                win::use_dot(dot);
            }
        }
        (s.settings.clone(), s.paused)
    };
    if let Some(items) = app.try_state::<TrayItems>() {
        for (item, (id, _)) in items.casts.iter().zip(CASTS) {
            let _ = item.set_checked(id == settings.cast);
        }
        let _ = items.pause.set_checked(paused);
        let _ = items.sound.set_checked(settings.sound);
    }
    let _ = app.emit("settings", settings);
    tell(app);
}

/// 不屬於設定的狀態：畫面是否顯示、游標是否被別的程式搶走
fn tell(app: &AppHandle) {
    let (shown, contested) = {
        let store = app.state::<Store>();
        let s = lock(&store);
        (s.shown, s.dotted && s.lost >= CONTESTED)
    };
    let _ = app.emit("status", (shown, contested));
}

const CONTESTED: u32 = 3;

/// 每秒看一次圓點還在不在。偶爾被換掉（例如改了 Windows 主題）就補回去；
/// 一直被換掉就別搶了，隔一陣子再試，等對方關掉便會自動恢復。
fn check_dot(app: &AppHandle) {
    let changed = {
        let store = app.state::<Store>();
        let mut s = lock(&store);
        if !s.dotted {
            return;
        }
        let before = s.lost >= CONTESTED;
        if win::dot_alive() {
            s.lost = 0;
        } else {
            s.lost += 1;
            if s.lost <= CONTESTED || s.lost % 10 == 0 {
                win::use_dot(true);
            }
        }
        before != (s.lost >= CONTESTED)
    };
    if changed {
        tell(app);
    }
}

fn change(app: &AppHandle, edit: impl FnOnce(&mut Shared)) -> std::io::Result<()> {
    let store = app.state::<Store>();
    let (saved, file) = {
        let mut s = lock(&store);
        edit(&mut s);
        (s.settings.clone(), s.file.clone())
    };
    apply(app);
    saved.write(&file)
}

#[tauri::command]
fn load(app: AppHandle, store: State<Store>) -> Settings {
    win::RESEND.store(true, std::sync::atomic::Ordering::Relaxed); // 畫面剛載入，重送滑鼠位置
    tell(&app);
    lock(&store).settings.clone()
}

#[tauri::command]
fn save(app: AppHandle, settings: Settings) -> Result<(), String> {
    change(&app, |s| s.settings = settings.clean()).map_err(|e| e.to_string())
}

#[tauri::command]
fn autostart(on: Option<bool>) -> Result<bool, String> {
    if let Some(on) = on {
        win::set_autostart(on).map_err(|e| e.to_string())?;
    }
    Ok(win::autostart())
}

fn open_settings(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    // 螢幕比較矮時縮短，內容可以捲動
    let tall = app.primary_monitor().ok().flatten().map_or(900.0, |m| m.size().height as f64 / m.scale_factor() * 0.85).min(900.0);
    // 在事件處理中直接建立 WebView2 視窗會卡死，換到別的執行緒
    let app = app.clone();
    std::thread::spawn(move || {
        let window = WebviewWindowBuilder::new(&app, "settings", WebviewUrl::App("settings.html".into()))
            .title("鸚鵡游標")
            .inner_size(440.0, tall)
            .min_inner_size(360.0, 420.0)
            .center()
            .build();
        if let Err(e) = window {
            eprintln!("無法開啟設定視窗：{e}");
        }
    });
}

fn on_menu(app: &AppHandle, event: MenuEvent) {
    let result = match event.id().as_ref() {
        "settings" => {
            open_settings(app);
            Ok(())
        }
        "pause" => change(app, |s| s.paused = !s.paused),
        "sound" => change(app, |s| s.settings.sound = !s.settings.sound),
        "quit" => {
            app.exit(0);
            Ok(())
        }
        id => change(app, |s| s.settings.cast = id.to_string()),
    };
    if let Err(e) = result {
        eprintln!("無法儲存設定：{e}");
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let casts = CASTS.iter().map(|(id, label)| CheckMenuItem::with_id(app, *id, *label, true, false, None::<&str>)).collect::<tauri::Result<Vec<_>>>()?;
    let pause = CheckMenuItem::with_id(app, "pause", "先休息一下（隱藏）", true, false, None::<&str>)?;
    let sound = CheckMenuItem::with_id(app, "sound", "鳥叫聲", true, false, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "設定…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "結束", true, None::<&str>)?;
    let (line1, line2) = (PredefinedMenuItem::separator(app)?, PredefinedMenuItem::separator(app)?);
    let mut items: Vec<&dyn IsMenuItem<Wry>> = casts.iter().map(|c| c as _).collect();
    items.extend([&line1 as &dyn IsMenuItem<Wry>, &sound, &pause, &settings, &line2, &quit]);
    let menu = Menu::with_items(app, &items)?;

    let mut tray = TrayIconBuilder::with_id("tray").tooltip("鸚鵡游標").menu(&menu).show_menu_on_left_click(false).on_menu_event(on_menu).on_tray_icon_event(|tray, event| {
        if let TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } = event {
            open_settings(tray.app_handle());
        }
    });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    app.manage(TrayItems { casts, pause, sound });
    Ok(())
}

/// 滑鼠事件 → 覆蓋視窗。座標換算成相對於視窗左上角
fn on_input(app: &AppHandle, event: win::Event) {
    use win::Event::*;
    let send = |kind: &str, x: i32, y: i32, scale: f64| {
        let _ = app.emit_to("overlay", "input", (kind, x, y, scale));
    };
    match event {
        Move { x, y, scale } => {
            let area = win::screens();
            send("move", x - area.x, y - area.y, scale)
        }
        Down => send("down", 0, 0, 0.0),
        Up => send("up", 0, 0, 0.0),
        Tap => send("tap", 0, 0, 0.0),
        Wheel => send("wheel", 0, 0, 0.0),
        Busy(on) => send("busy", on as i32, 0, 0.0),
        // 以下會動到視窗或共用狀態，一律回主執行緒做，才不會和選單互相等待
        Layout(_) | Second | Fullscreen(_) => {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || on_state(&handle, event));
        }
    }
}

fn on_state(app: &AppHandle, event: win::Event) {
    match event {
        win::Event::Layout(area) => {
            if let Some(hwnd) = overlay(app) {
                win::place_overlay(hwnd, area);
            }
        }
        win::Event::Fullscreen(on) => {
            lock(&app.state::<Store>()).fullscreen = on;
            apply(app);
        }
        _ => check_dot(app),
    }
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let file = app.path().app_config_dir()?.join("settings.json");
    let first_run = !file.exists();
    let settings = Settings::read(&file);
    app.manage(Store::new(Shared { file, settings, paused: false, fullscreen: false, shown: false, dotted: false, guarded: false, lost: 0 }));

    let window = WebviewWindowBuilder::new(app, "overlay", WebviewUrl::App("overlay.html".into()))
        .title("鸚鵡游標（畫面）")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build()?;
    window.set_ignore_cursor_events(true)?;
    win::place_overlay(window.hwnd()?.0 as _, win::screens());

    build_tray(&handle)?;
    apply(&handle);
    let _ = change(&handle, |_| {}); // 第一次執行時把預設值寫成檔案
    if first_run {
        open_settings(&handle);
    }
    win::watch(move |event| on_input(&handle, event));
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("--guard") => return win::guard(args.get(2).and_then(|p| p.parse().ok()).unwrap_or(0)),
        Some("--restore") => return win::restore_cursors(),
        _ => {}
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            // 再執行一次就打開設定；加上 --quit 則是請正在執行的那一個結束
            if args.iter().any(|a| a == "--quit") {
                app.exit(0)
            } else {
                open_settings(app)
            }
        }))
        .invoke_handler(tauri::generate_handler![load, save, autostart])
        .setup(|app| if std::env::args().any(|a| a == "--quit") { std::process::exit(0) } else { setup(app) })
        .build(tauri::generate_context!())
        .expect("無法啟動鸚鵡游標")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                if lock(&app.state::<Store>()).dotted {
                    win::use_dot(false);
                }
            }
        });
}
