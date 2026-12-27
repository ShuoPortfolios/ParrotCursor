// 鳥的外型與動作只有一份，放在 ../prototype；編譯前複製進 ui/engine。
use std::{fs, path::Path};

fn main() {
    let (from, to) = (Path::new("../prototype"), Path::new("ui/engine"));
    fs::create_dir_all(to).expect("無法建立 ui/engine");
    for name in ["bird.js", "motion.js", "flock.js", "view.js", "voice.js"] {
        let source = from.join(name);
        println!("cargo:rerun-if-changed={}", source.display());
        let text = fs::read(&source).unwrap_or_else(|e| panic!("讀不到 {}：{e}", source.display()));
        // 內容沒變就不要重寫，免得每次都觸發重新編譯
        if fs::read(to.join(name)).ok().as_ref() != Some(&text) {
            fs::write(to.join(name), text).expect("無法寫入 ui/engine");
        }
    }
    println!("cargo:rerun-if-changed=ui");
    tauri_build::build()
}
