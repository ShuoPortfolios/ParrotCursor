//! 和 Windows 打交道的部分：讀滑鼠、換游標、擺放覆蓋視窗、開機啟動。
//!
//! 滑鼠用 Raw Input 讀取。它只是「旁聽」，不像全域掛鉤會卡在輸入的路上，所以不會讓滑鼠變慢。
//! 完全不讀鍵盤。

use std::{
    cell::RefCell,
    ffi::c_void,
    mem::{size_of, zeroed},
    ptr::{null, null_mut},
    sync::atomic::{AtomicBool, Ordering::Relaxed},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    System::{LibraryLoader::GetModuleHandleW, Registry::*, Threading::*},
    UI::{HiDpi::*, Input::KeyboardAndMouse::*, Input::*, WindowsAndMessaging::*},
};

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

// ---- 滑鼠 ----------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Event {
    /// 螢幕座標（實體像素）與所在螢幕的縮放倍率
    Move { x: i32, y: i32, scale: f64 },
    Down,
    Up,
    /// 右鍵或中鍵：啄一下就好，不拖曳
    Tap,
    Wheel,
    /// Windows 顯示忙碌游標
    Busy(bool),
    /// 有全螢幕程式在前面
    Fullscreen(bool),
    /// 螢幕配置改變
    Layout(Area),
    /// 每秒一次，讓主程式做例行檢查
    Second,
}

/// Raw Input 的按鍵旗標 → 事件。它回報的是實體按鍵，左右對調的設定要自己處理。
fn decode(flags: u32, swapped: bool) -> impl Iterator<Item = Event> {
    let (down, up, other) = if swapped {
        (RI_MOUSE_RIGHT_BUTTON_DOWN, RI_MOUSE_RIGHT_BUTTON_UP, RI_MOUSE_LEFT_BUTTON_DOWN)
    } else {
        (RI_MOUSE_LEFT_BUTTON_DOWN, RI_MOUSE_LEFT_BUTTON_UP, RI_MOUSE_RIGHT_BUTTON_DOWN)
    };
    [
        (down, Event::Down),
        (up, Event::Up),
        (other | RI_MOUSE_MIDDLE_BUTTON_DOWN, Event::Tap),
        (RI_MOUSE_WHEEL | RI_MOUSE_HWHEEL, Event::Wheel),
    ]
    .into_iter()
    .filter(move |(mask, _)| flags & *mask as u32 != 0)
    .map(|(_, e)| e)
}

/// 所有螢幕合起來的範圍
pub fn screens() -> Area {
    unsafe {
        Area {
            x: GetSystemMetrics(SM_XVIRTUALSCREEN),
            y: GetSystemMetrics(SM_YVIRTUALSCREEN),
            w: GetSystemMetrics(SM_CXVIRTUALSCREEN),
            h: GetSystemMetrics(SM_CYVIRTUALSCREEN),
        }
    }
}

/// 設成 true 後，下一次檢查會重送目前狀態（畫面剛載入時用）
pub static RESEND: AtomicBool = AtomicBool::new(false);
/// 鳥躲起來時設成 false：完全不聽滑鼠，玩遊戲時不佔資源
pub static LISTEN: AtomicBool = AtomicBool::new(true);

/// 前景視窗沒有標題列、又蓋滿它所在的螢幕，就是全螢幕程式（桌面本身和開始功能表除外）
fn fullscreen_app() -> bool {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() || hwnd == GetShellWindow() || GetWindowLongPtrW(hwnd, GWL_STYLE) as u32 & WS_CAPTION == WS_CAPTION {
            return false;
        }
        let mut name = [0u16; 64];
        let len = GetClassNameW(hwnd, name.as_mut_ptr(), name.len() as i32).max(0) as usize;
        if ["Progman", "WorkerW", "Shell_TrayWnd", "Windows.UI.Core.CoreWindow", "XamlExplorerHostIslandWindow"].contains(&String::from_utf16_lossy(&name[..len]).as_str()) {
            return false;
        }
        let mut info: MONITORINFO = zeroed();
        info.cbSize = size_of::<MONITORINFO>() as u32;
        let mut r: RECT = zeroed();
        GetWindowRect(hwnd, &mut r) != 0 && GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info) != 0 && covers(&r, &info.rcMonitor)
    }
}

fn covers(window: &RECT, screen: &RECT) -> bool {
    window.left <= screen.left && window.top <= screen.top && window.right >= screen.right && window.bottom >= screen.bottom
}

unsafe fn hear_mouse(hwnd: HWND, on: bool) {
    let mouse = RAWINPUTDEVICE { usUsagePage: 1, usUsage: 2, dwFlags: if on { RIDEV_INPUTSINK } else { RIDEV_REMOVE }, hwndTarget: if on { hwnd } else { null_mut() } };
    if RegisterRawInputDevices(&mouse, 1, size_of::<RAWINPUTDEVICE>() as u32) == 0 {
        eprintln!("無法切換滑鼠輸入：{}", std::io::Error::last_os_error());
    }
}

const TICK: u32 = 100; // 毫秒
const PACE: Duration = Duration::from_millis(6); // 移動事件的最短間隔

struct Watcher {
    hearing: bool,
    send: Box<dyn Fn(Event)>,
    at: (i32, i32),
    sent: Instant,
    down: bool,
    busy: bool,
    fullscreen: bool,
    area: Area,
    ticks: u32,
}

thread_local!(static WATCHER: RefCell<Option<Watcher>> = const { RefCell::new(None) });

impl Watcher {
    fn follow(&mut self, now: bool) {
        let mut p = POINT { x: 0, y: 0 };
        if (!now && self.sent.elapsed() < PACE) || unsafe { GetCursorPos(&mut p) } == 0 || (p.x, p.y) == self.at {
            return;
        }
        self.at = (p.x, p.y);
        self.sent = Instant::now();
        let (mut dx, mut dy) = (96, 96);
        unsafe { GetDpiForMonitor(MonitorFromPoint(p, MONITOR_DEFAULTTONEAREST), MDT_EFFECTIVE_DPI, &mut dx, &mut dy) };
        (self.send)(Event::Move { x: p.x, y: p.y, scale: dx as f64 / 96.0 });
    }

    fn input(&mut self, handle: HRAWINPUT) {
        let mut raw: RAWINPUT = unsafe { zeroed() };
        let mut size = size_of::<RAWINPUT>() as u32;
        let got = unsafe { GetRawInputData(handle, RID_INPUT, &mut raw as *mut _ as *mut c_void, &mut size, size_of::<RAWINPUTHEADER>() as u32) };
        if got == u32::MAX || raw.header.dwType != RIM_TYPEMOUSE {
            return;
        }
        let flags = unsafe { raw.data.mouse.Anonymous.Anonymous.usButtonFlags } as u32;
        if flags == 0 {
            return self.follow(false);
        }
        self.follow(true); // 先更新位置，點擊才會落在對的地方
        for event in decode(flags, unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0) {
            match event {
                Event::Down => self.down = true,
                Event::Up => self.down = false,
                _ => {}
            }
            (self.send)(event);
        }
    }

    /// 定時檢查：補送最後的位置，以及那些沒有事件可聽的狀態
    fn tick(&mut self, hwnd: HWND) {
        self.ticks += 1;
        if self.ticks % 10 == 0 {
            self.survey();
        }
        let listen = LISTEN.load(Relaxed);
        if listen != self.hearing {
            self.hearing = listen;
            unsafe { hear_mouse(hwnd, listen) };
            if listen {
                RESEND.store(true, Relaxed);
            } else if std::mem::take(&mut self.down) {
                (self.send)(Event::Up); // 躲起來前先放開
            }
        }
        if !listen {
            return;
        }
        let resend = RESEND.swap(false, Relaxed);
        if resend {
            self.at = (i32::MIN, 0);
        }
        self.follow(true);

        // 在系統管理員權限的視窗上放開按鍵時收不到事件，自己補一個，免得鳥一直叼著
        if self.down {
            let key = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 { VK_RBUTTON } else { VK_LBUTTON };
            if unsafe { GetAsyncKeyState(key as i32) } >= 0 {
                self.down = false;
                (self.send)(Event::Up);
            }
        }

        let busy = unsafe {
            let mut info: CURSORINFO = zeroed();
            info.cbSize = size_of::<CURSORINFO>() as u32;
            GetCursorInfo(&mut info) != 0 && !info.hCursor.is_null() && [IDC_WAIT, IDC_APPSTARTING].iter().any(|id| LoadCursorW(null_mut(), *id) == info.hCursor)
        };
        if busy != self.busy || resend {
            self.busy = busy;
            (self.send)(Event::Busy(busy));
        }
    }

    /// 每秒一次：螢幕配置、全螢幕程式
    fn survey(&mut self) {
        let area = screens();
        if area != self.area {
            self.area = area;
            (self.send)(Event::Layout(area));
        }
        let fullscreen = fullscreen_app();
        if fullscreen != self.fullscreen {
            self.fullscreen = fullscreen;
            (self.send)(Event::Fullscreen(fullscreen));
        }
        (self.send)(Event::Second);
    }
}

unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if msg == WM_INPUT || msg == WM_TIMER {
        WATCHER.with(|cell| {
            // 重入時直接略過，下一次檢查會補上
            if let Ok(mut slot) = cell.try_borrow_mut() {
                if let Some(watcher) = slot.as_mut() {
                    if msg == WM_INPUT { watcher.input(l as HRAWINPUT) } else { watcher.tick(hwnd) }
                }
            }
        });
    }
    DefWindowProcW(hwnd, msg, w, l)
}

/// 在自己的執行緒上旁聽滑鼠，直到程式結束
pub fn watch(send: impl Fn(Event) + Send + 'static) {
    std::thread::spawn(move || unsafe {
        let area = screens();
        WATCHER.with(|cell| {
            *cell.borrow_mut() = Some(Watcher { hearing: true, send: Box::new(send), at: (i32::MIN, 0), sent: Instant::now(), down: false, busy: false, fullscreen: false, area, ticks: 0 });
        });
        let class = wide("ParrotCursorInput");
        let instance = GetModuleHandleW(null());
        let mut wc: WNDCLASSW = zeroed();
        wc.lpfnWndProc = Some(window_proc);
        wc.hInstance = instance;
        wc.lpszClassName = class.as_ptr();
        RegisterClassW(&wc);
        let hwnd = CreateWindowExW(0, class.as_ptr(), null(), 0, 0, 0, 0, 0, HWND_MESSAGE, null_mut(), instance, null());
        hear_mouse(hwnd, true);
        SetTimer(hwnd, 1, TICK, None);
        let mut msg: MSG = zeroed();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            DispatchMessageW(&msg);
        }
    });
}

// ---- 覆蓋視窗 --------------------------------------------------------------

/// 鋪滿所有螢幕、永遠在最上層、不搶焦點、不出現在 Alt+Tab。
/// 少一個像素，並標上 NonRudeHWND，Windows 才不會把它當成全螢幕程式。
pub fn place_overlay(hwnd: HWND, area: Area) {
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style | (WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW) as isize);
        SetPropW(hwnd, wide("NonRudeHWND").as_ptr(), 1 as HANDLE);
        SetWindowPos(hwnd, HWND_TOPMOST, area.x, area.y, area.w, area.h - 1, SWP_NOACTIVATE);
    }
}

pub fn show_overlay(hwnd: HWND, on: bool) {
    unsafe { ShowWindow(hwnd, if on { SW_SHOWNOACTIVATE } else { SW_HIDE }) };
}

// ---- 游標 ------------------------------------------------------------------

const ORANGE: [f64; 3] = [255.0, 122.0, 28.0];
const BLUE: [f64; 3] = [47.0, 127.0, 240.0];

/// n×n 的 BGRA 圓點，直接算出每個像素的覆蓋率。ring 為外圈（可以點的東西）
fn dot_pixels(n: usize, fill: [f64; 3], ring: bool) -> Vec<u8> {
    let unit = n as f64 / 32.0;
    let mut out = vec![0u8; n * n * 4];
    for (i, px) in out.chunks_exact_mut(4).enumerate() {
        let (x, y) = ((i % n) as f64 + 0.5 - n as f64 / 2.0, (i / n) as f64 + 0.5 - n as f64 / 2.0);
        let r = x.hypot(y) / unit;
        let disc = |radius: f64| ((radius - r) * unit + 0.5).clamp(0.0, 1.0);
        let band = |radius: f64, half: f64| ((half - (r - radius).abs()) * unit + 0.5).clamp(0.0, 1.0);
        // 由下往上疊：深色外緣、白圈、中心
        let mut layers = vec![(disc(7.0) * 0.45, [0.0; 3]), (disc(6.0), [255.0; 3]), (disc(4.0), fill)];
        if ring {
            layers.splice(0..0, [(band(10.5, 2.0) * 0.45, [0.0; 3]), (band(10.5, 1.3), [255.0; 3]), (band(10.5, 0.6), fill)]);
        }
        let (mut c, mut a) = ([0.0; 3], 0.0);
        for (cover, color) in layers {
            let total = cover + a * (1.0 - cover);
            if total > 0.0 {
                for k in 0..3 {
                    c[k] = (color[k] * cover + c[k] * a * (1.0 - cover)) / total;
                }
            }
            a = total;
        }
        px.copy_from_slice(&[c[2].round() as u8, c[1].round() as u8, c[0].round() as u8, (a * 255.0).round() as u8]);
    }
    out
}

unsafe fn dot_cursor(fill: [f64; 3], ring: bool) -> HCURSOR {
    let n = GetSystemMetrics(SM_CXCURSOR).max(32);
    let mut info: BITMAPINFO = zeroed();
    info.bmiHeader = BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: n, biHeight: -n, biPlanes: 1, biBitCount: 32, ..zeroed() };
    let mut bits: *mut c_void = null_mut();
    let color = CreateDIBSection(null_mut(), &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
    if color.is_null() {
        return null_mut();
    }
    let pixels = dot_pixels(n as usize, fill, ring);
    std::ptr::copy_nonoverlapping(pixels.as_ptr(), bits as *mut u8, pixels.len());
    let blank = vec![0u8; (((n + 15) / 16) * 2 * n) as usize];
    let mask = CreateBitmap(n, n, 1, 1, blank.as_ptr() as *const c_void);
    let icon = ICONINFO { fIcon: 0, xHotspot: n as u32 / 2, yHotspot: n as u32 / 2, hbmMask: mask, hbmColor: color };
    let cursor = CreateIconIndirect(&icon);
    DeleteObject(mask);
    DeleteObject(color);
    cursor
}

/// 換成小圓點（箭頭、手指、忙碌），或還原成使用者自己的游標。
/// 打字的 I 形和縮放箭頭保持原樣，它們有實際用途。
pub fn use_dot(on: bool) {
    if !on {
        return restore_cursors();
    }
    for (id, fill, ring) in [(OCR_NORMAL, ORANGE, false), (OCR_HAND, ORANGE, true), (OCR_APPSTARTING, BLUE, false), (OCR_WAIT, BLUE, true)] {
        unsafe {
            let cursor = dot_cursor(fill, ring);
            if !cursor.is_null() && SetSystemCursor(cursor, id) == 0 {
                DestroyCursor(cursor); // 成功時由系統接手，失敗才自己釋放
            }
        }
    }
}

/// 現在的箭頭還是我們的圓點嗎？別的程式或 Windows 自己都可能把它換掉
pub fn dot_alive() -> bool {
    unsafe {
        let mut info: ICONINFO = zeroed();
        if GetIconInfo(LoadCursorW(null_mut(), IDC_ARROW), &mut info) == 0 {
            return false;
        }
        let colored = !info.hbmColor.is_null();
        DeleteObject(info.hbmMask);
        DeleteObject(info.hbmColor);
        colored && info.xHotspot >= 8 && info.xHotspot == info.yHotspot // 箭頭的熱點在左上角，圓點在正中央
    }
}

/// 從使用者的 Windows 設定重新載入所有游標
pub fn restore_cursors() {
    unsafe { SystemParametersInfoW(SPI_SETCURSORS, 0, null_mut(), 0) };
}

/// 守護程序：等主程式結束（包括當掉或被強制關閉），再還原游標
pub fn guard(pid: u32) {
    unsafe {
        let process = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if !process.is_null() {
            WaitForSingleObject(process, INFINITE);
            CloseHandle(process);
        }
    }
    restore_cursors();
}

// ---- 開機啟動 --------------------------------------------------------------

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_NAME: &str = "ParrotCursor";

pub fn autostart() -> bool {
    unsafe { RegGetValueW(HKEY_CURRENT_USER, wide(RUN_KEY).as_ptr(), wide(RUN_NAME).as_ptr(), RRF_RT_REG_SZ, null_mut(), null_mut(), null_mut()) == ERROR_SUCCESS }
}

pub fn set_autostart(on: bool) -> std::io::Result<()> {
    let (key, name) = (wide(RUN_KEY), wide(RUN_NAME));
    let code = unsafe {
        if on {
            let command = wide(&format!("\"{}\"", std::env::current_exe()?.display()));
            RegSetKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), REG_SZ, command.as_ptr() as *const c_void, (command.len() * 2) as u32)
        } else {
            match RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr()) {
                ERROR_FILE_NOT_FOUND => ERROR_SUCCESS,
                code => code,
            }
        }
    };
    if code == ERROR_SUCCESS { Ok(()) } else { Err(std::io::Error::from_raw_os_error(code as i32)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buttons() {
        let list = |flags: u32, swapped| decode(flags, swapped).collect::<Vec<_>>();
        assert_eq!(list(RI_MOUSE_LEFT_BUTTON_DOWN as u32, false), [Event::Down]);
        assert_eq!(list(RI_MOUSE_LEFT_BUTTON_UP as u32, false), [Event::Up]);
        assert_eq!(list(RI_MOUSE_RIGHT_BUTTON_DOWN as u32, false), [Event::Tap]);
        assert_eq!(list(RI_MOUSE_WHEEL as u32, false), [Event::Wheel]);
        // 左右鍵對調
        assert_eq!(list(RI_MOUSE_RIGHT_BUTTON_DOWN as u32, true), [Event::Down]);
        assert_eq!(list(RI_MOUSE_RIGHT_BUTTON_UP as u32, true), [Event::Up]);
        assert_eq!(list(RI_MOUSE_LEFT_BUTTON_DOWN as u32, true), [Event::Tap]);
        assert_eq!(list(0, false), []);
    }

    #[test]
    fn fullscreen_means_the_whole_monitor() {
        let rect = |left, top, right, bottom| RECT { left, top, right, bottom };
        let screen = rect(-3840, 0, 0, 2160);
        assert!(covers(&rect(-3840, 0, 0, 2160), &screen));
        assert!(!covers(&rect(-3840, 0, 0, 2112), &screen)); // 留著工作列
        assert!(!covers(&rect(0, 0, 3840, 2160), &screen)); // 在另一個螢幕
    }

    #[test]
    fn dot_is_solid_in_the_middle_and_clear_outside() {
        for n in [32usize, 48, 64] {
            let p = dot_pixels(n, ORANGE, false);
            let at = |x: usize, y: usize| &p[(y * n + x) * 4..][..4];
            assert_eq!(at(n / 2, n / 2), [28, 122, 255, 255]);
            assert_eq!(at(0, 0)[3], 0);
            assert_eq!(at(n / 2, n / 2 + n * 10 / 32)[3], 0);
            assert!(dot_pixels(n, ORANGE, true)[((n / 2 + n * 10 / 32) * n + n / 2) * 4 + 3] > 200);
        }
    }
}
