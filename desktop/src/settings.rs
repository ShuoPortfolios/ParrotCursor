//! 設定值，以及存取設定檔。

use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// sun、ringneck、senegal 或 trio
    pub cast: String,
    /// 單隻與三隻各自的大小（站立時的高度，px）
    pub size: f64,
    pub trio_size: f64,
    /// 滑鼠靜止幾秒後睡著
    pub sleep: f64,
    /// 鳥叫聲；沒事時也會自己叫；音量 0..100
    pub sound: bool,
    pub chatty: bool,
    pub volume: f64,
    /// 把 Windows 箭頭換成小圓點
    pub dot: bool,
    /// 有全螢幕程式時躲起來
    pub hide_fullscreen: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self { cast: "trio".into(), size: 80.0, trio_size: 55.0, sleep: 40.0, sound: true, chatty: true, volume: 50.0, dot: true, hide_fullscreen: true }
    }
}

pub const CASTS: [(&str, &str); 4] = [("sun", "金太陽"), ("ringneck", "黃色月輪"), ("senegal", "塞內加爾"), ("trio", "三隻一起")];

impl Settings {
    /// 設定檔可能被手動改過，超出範圍的值拉回來
    pub fn clean(mut self) -> Self {
        let d = Self::default();
        if !CASTS.iter().any(|(id, _)| *id == self.cast) {
            self.cast = d.cast;
        }
        let fit = |v: f64, lo: f64, hi: f64, or: f64| if v.is_finite() { v.clamp(lo, hi) } else { or };
        self.size = fit(self.size, 35.0, 180.0, d.size);
        self.trio_size = fit(self.trio_size, 35.0, 180.0, d.trio_size);
        self.sleep = fit(self.sleep, 5.0, 600.0, d.sleep);
        self.volume = fit(self.volume, 5.0, 100.0, d.volume);
        self
    }

    /// 檔案不存在或壞掉時用預設值
    pub fn read(path: &Path) -> Self {
        fs::read(path).ok().and_then(|b| serde_json::from_slice::<Self>(&b).ok()).unwrap_or_default().clean()
    }

    pub fn write(&self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir)?;
        }
        // 先寫到旁邊再換過去，中途斷電也不會留下半個檔案
        let temp = path.with_extension("tmp");
        fs::write(&temp, serde_json::to_vec_pretty(self)?)?;
        fs::rename(temp, path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bad_values_fall_back() {
        let s: Settings = serde_json::from_str(r#"{"cast":"cat","size":9999,"sleep":-3,"volume":900}"#).unwrap();
        let s = s.clean();
        assert_eq!((s.cast.as_str(), s.size, s.sleep, s.trio_size, s.volume), ("trio", 180.0, 5.0, 55.0, 100.0));
    }

    #[test]
    fn old_file_keeps_its_values() {
        // 第一版的設定檔沒有聲音相關的欄位
        let s: Settings = serde_json::from_str(r#"{"cast":"trio","size":80.0,"trio_size":60.0,"sleep":40.0,"dot":false,"hide_fullscreen":true}"#).unwrap();
        assert_eq!(s, Settings { trio_size: 60.0, dot: false, ..Default::default() });
    }

    #[test]
    fn round_trip_and_broken_file() {
        let path = std::env::temp_dir().join(format!("parrot-settings-{}.json", std::process::id()));
        let s = Settings { cast: "sun".into(), dot: false, ..Default::default() };
        s.write(&path).unwrap();
        assert_eq!(Settings::read(&path), s);
        fs::write(&path, b"{ not json").unwrap();
        assert_eq!(Settings::read(&path), Settings::default());
        fs::remove_file(&path).unwrap();
        assert_eq!(Settings::read(&path), Settings::default());
    }
}
