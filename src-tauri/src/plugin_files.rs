//! The files a user picks in a plugin's window or saves from it, a part at a time (src/lib/plugins/files.ts decides which).
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

const MOST_PART: u64 = 16 << 20;

fn part(path: &str, from: u64, length: u64) -> std::io::Result<Vec<u8>> {
    let mut f = std::fs::File::open(path)?;
    f.seek(SeekFrom::Start(from))?;
    let mut data = vec![];
    f.take(length.min(MOST_PART)).read_to_end(&mut data)?;
    Ok(data)
}
/// where it's kept until all of it is there
fn beside(path: &str) -> PathBuf { PathBuf::from(format!("{path}.part")) }
fn add(path: &str, data: &[u8], first: bool) -> std::io::Result<()> {
    let mut f = std::fs::OpenOptions::new().write(true).create(first).truncate(first).append(!first).open(beside(path))?;
    f.write_all(data)
}
fn finish(path: &str, good: bool) -> std::io::Result<()> {
    let part = beside(path);
    if good { std::fs::rename(&part, path) } else { let _ = std::fs::remove_file(part); Ok(()) }
}

#[tauri::command]
pub fn file_size(path: String) -> Result<u64, String> {
    let m = std::fs::metadata(&path).map_err(|e| format!("Could not open {path}: {e}"))?;
    if m.is_file() { Ok(m.len()) } else { Err(format!("Could not open {path}")) }
}

#[tauri::command(async)]
pub fn file_part(path: String, from: u64, length: u64) -> Result<tauri::ipc::Response, String> {
    part(&path, from, length).map(tauri::ipc::Response::new).map_err(|e| format!("Could not open {path}: {e}"))
}

/// A header can't hold every letter, so the path comes as encodeURIComponent makes it
fn decoded(s: &str) -> Option<String> {
    let (b, mut out, mut i) = (s.as_bytes(), vec![], 0);
    while i < b.len() {
        if b[i] == b'%' { out.push(u8::from_str_radix(s.get(i + 1..i + 3)?, 16).ok()?); i += 3; } else { out.push(b[i]); i += 1; }
    }
    String::from_utf8(out).ok()
}

#[tauri::command(async)]
pub fn save_part(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let text = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    let path = decoded(&text("path")).ok_or("no path")?;
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else { return Err("no data".into()) };
    if !Path::new(&path).is_absolute() { return Err("no path".into()); }
    add(&path, data, text("first") == "1").map_err(|e| format!("Could not save {path}: {e}"))
}

#[tauri::command(async)]
pub fn save_end(path: String, good: bool) -> Result<(), String> {
    finish(&path, good).map_err(|e| format!("Could not save {path}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_and_saves_in_parts() {
        let dir = std::env::temp_dir().join(format!("pilight-files-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a b é.ply").to_string_lossy().into_owned();
        std::fs::write(&path, "before").unwrap();
        add(&path, b"one", true).unwrap();
        add(&path, b"two", false).unwrap();
        // the one there was stays until the new one is whole
        assert_eq!(std::fs::read(&path).unwrap(), b"before");
        finish(&path, true).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"onetwo");
        assert_eq!((part(&path, 2, 3).unwrap(), part(&path, 6, 3).unwrap()), (b"etw".to_vec(), vec![]));
        add(&path, b"half", true).unwrap();
        finish(&path, false).unwrap();
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        assert!(file_size(dir.to_string_lossy().into_owned()).is_err() && file_size(path).unwrap() == 6);
        std::fs::remove_dir_all(dir).unwrap();
        assert_eq!(decoded("%2Fa%20b%C3%A9.ply").as_deref(), Some("/a bé.ply"));
        assert_eq!((decoded("%"), decoded("%zz"), decoded("%ff")), (None, None, None));
    }
}
