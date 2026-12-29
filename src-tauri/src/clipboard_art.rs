//! Paste from other drawing apps (PiLight#257): what Illustrator, Inkscape, Affinity and others leave on the computer's
//! clipboard, as a PDF, an SVG or a picture. The page copies its own objects itself, so it says when it did (`clipboard_mark`):
//! a paste then takes the other app's only when something was copied there since.
use std::sync::Mutex;

/// What was on the clipboard when objects were last copied in PiLight.
static MARK: Mutex<Option<u64>> = Mutex::new(None);

/// Larger than any drawing: something else, or a mistake.
const MAX_BYTES: usize = 200 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind { Pdf, Svg, Png, Text }

struct Raw { kind: Kind, bytes: Vec<u8> }

#[derive(serde::Serialize)]
pub struct Art { kind: &'static str, path: String }

/// The formats worth trying, best first. Illustrator's PDF comes before its SVG: that one counts in points without saying so.
/// Plain non-SVG text comes last so copied text from other apps can be pasted as text when no vector/image was copied.
fn in_order(from_illustrator: bool, found: Vec<Raw>) -> Vec<(&'static str, Vec<u8>)> {
    let mut v: Vec<(u8, &'static str, Vec<u8>)> = found
        .into_iter()
        .filter(|r| !r.bytes.is_empty() && r.bytes.len() <= MAX_BYTES)
        .filter_map(|r| {
            let (rank, name, is_text_like) = match r.kind {
                Kind::Pdf => (1u8, r.bytes.windows(5).take(1024).any(|w| w == b"%PDF-").then_some("pdf")?, false),
                Kind::Png => (3u8, r.bytes.starts_with(b"\x89PNG").then_some("png")?, false),
                Kind::Svg => (if from_illustrator { 2 } else { 0 }, is_svg(&r.bytes).then_some("svg")?, true),
                Kind::Text => {
                    if is_svg(&r.bytes) {
                        (2u8, "svg", true)
                    } else {
                        let s = std::str::from_utf8(&r.bytes).ok()?;
                        if s.trim_matches(|c: char| c == '\0' || c.is_whitespace()).is_empty() { return None; }
                        (4u8, "txt", true)
                    }
                }
            };
            // Windows and GTK end text with zeros
            let bytes = if is_text_like { let n = r.bytes.iter().rposition(|b| *b != 0).map_or(0, |i| i + 1); r.bytes[..n].to_vec() } else { r.bytes };
            Some((rank, name, bytes))
        })
        .collect();
    v.sort_by_key(|x| x.0);
    v.dedup_by_key(|x| x.1);
    v.into_iter().map(|(_, n, b)| (n, b)).collect()
}

/// Text that is an SVG file: Illustrator and Affinity can copy one as plain text.
fn is_svg(b: &[u8]) -> bool {
    let head = String::from_utf8_lossy(&b[..b.len().min(4096)]);
    let s = head.trim_start_matches('\u{feff}').trim_start();
    s.starts_with("<svg") || ((s.starts_with("<?xml") || s.starts_with("<!")) && head.contains("<svg"))
}

/// Objects were copied in PiLight: they're what Paste gives until another app copies something.
#[tauri::command]
pub async fn clipboard_mark(app: tauri::AppHandle) {
    let now = on_main(&app, os::stamp).await.flatten();
    *MARK.lock().unwrap_or_else(|e| e.into_inner()) = now;
}

/// The drawing another app left on the clipboard, as files to import, best first; none when PiLight copied last.
#[tauri::command]
pub async fn clipboard_art(app: tauri::AppHandle) -> Result<Vec<Art>, String> {
    let mark = *MARK.lock().unwrap_or_else(|e| e.into_inner());
    let found = on_main(&app, move || {
        let now = os::stamp();
        if mark.is_some() && mark == now { (false, vec![]) } else { os::read() }
    })
    .await
    .unwrap_or_default();
    let dir = std::env::temp_dir().join(format!("pilight-paste-{}", std::process::id()));
    let art = in_order(found.0, found.1);
    if !art.is_empty() {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    art.into_iter()
        .map(|(kind, bytes)| {
            let path = dir.join(format!("paste.{kind}"));
            std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
            Ok(Art { kind, path: path.to_string_lossy().into_owned() })
        })
        .collect()
}

/// The pasted files are only needed while they're read.
#[tauri::command]
pub fn clipboard_done() {
    let _ = std::fs::remove_dir_all(std::env::temp_dir().join(format!("pilight-paste-{}", std::process::id())));
}

/// The clipboard belongs to the main thread on the Mac and in GTK.
async fn on_main<T: Send + 'static>(app: &tauri::AppHandle, f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || { let _ = tx.send(f()); }).ok()?;
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(20)).ok()).await.ok()?
}


#[cfg(target_os = "macos")]
mod os {
    use super::{Kind, Raw};
    use objc2::msg_send;
    use objc2::rc::autoreleasepool;
    use objc2::runtime::{AnyClass, AnyObject};

    fn general() -> Option<*mut AnyObject> {
        // SAFETY: a class method without arguments; the shared pasteboard lives as long as the app
        let p: *mut AnyObject = unsafe { msg_send![AnyClass::get(c"NSPasteboard")?, generalPasteboard] };
        (!p.is_null()).then_some(p)
    }

    pub fn stamp() -> Option<u64> {
        // SAFETY: a live pasteboard, on the main thread (on_main)
        general().map(|p| { let n: isize = unsafe { msg_send![p, changeCount] }; n as u64 })
    }

    pub fn read() -> (bool, Vec<Raw>) { general().map(|p| read_from(p)).unwrap_or_default() }

    /// SAFETY of the calls: `p` is a live NSPasteboard, and everything it returns is used inside the pool.
    pub fn read_from(p: *mut AnyObject) -> (bool, Vec<Raw>) {
        autoreleasepool(|_| unsafe {
            let types: *mut AnyObject = msg_send![p, types];
            if types.is_null() { return (false, vec![]); }
            let n: usize = msg_send![types, count];
            let (mut ai, mut out) = (false, vec![]);
            for i in 0..n {
                let t: *mut AnyObject = msg_send![types, objectAtIndex: i];
                let c: *const std::ffi::c_char = msg_send![t, UTF8String];
                if c.is_null() { continue; }
                let name = std::ffi::CStr::from_ptr(c).to_string_lossy().to_lowercase();
                ai |= name.contains("illustrator");
                let kind = match name.as_str() {
                    "com.adobe.pdf" => Kind::Pdf,
                    "public.svg-image" | "org.w3.svg" | "image/svg+xml" => Kind::Svg,
                    "public.png" => Kind::Png,
                    "public.utf8-plain-text" => Kind::Text,
                    _ => continue,
                };
                let d: *mut AnyObject = msg_send![p, dataForType: t];
                if d.is_null() { continue; }
                let len: usize = msg_send![d, length];
                let b: *const std::ffi::c_void = msg_send![d, bytes];
                if b.is_null() || len == 0 { continue; }
                out.push(Raw { kind, bytes: std::slice::from_raw_parts(b as *const u8, len).to_vec() });
            }
            (ai, out)
        })
    }
}

#[cfg(target_os = "windows")]
mod os {
    use super::{Kind, Raw};
    use windows_sys::Win32::System::DataExchange::{CloseClipboard, EnumClipboardFormats, GetClipboardData, GetClipboardFormatNameW, GetClipboardSequenceNumber, OpenClipboard};
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

    const CF_UNICODETEXT: u32 = 13;

    pub fn stamp() -> Option<u64> {
        // SAFETY: no arguments, no state
        Some(unsafe { GetClipboardSequenceNumber() } as u64)
    }

    pub fn read() -> (bool, Vec<Raw>) {
        // another app can hold the clipboard for a moment
        let open = (0..10).any(|i| {
            if i > 0 { std::thread::sleep(std::time::Duration::from_millis(20)); }
            // SAFETY: opened for this thread, and closed below
            unsafe { OpenClipboard(std::ptr::null_mut()) != 0 }
        });
        if !open { return (false, vec![]); }
        let (mut ai, mut out, mut f) = (false, vec![], 0u32);
        // SAFETY: the clipboard is open; each block is locked while it's copied, for the size Windows gives
        unsafe {
            loop {
                f = EnumClipboardFormats(f);
                if f == 0 { break; }
                let mut buf = [0u16; 128];
                let n = GetClipboardFormatNameW(f, buf.as_mut_ptr(), buf.len() as i32).max(0) as usize;
                let name = String::from_utf16_lossy(&buf[..n]).to_lowercase();
                ai |= name.contains("illustrator");
                let kind = match name.as_str() {
                    "portable document format" | "application/pdf" => Kind::Pdf,
                    "image/svg+xml" | "scalable vector graphics" => Kind::Svg,
                    "png" | "image/png" => Kind::Png,
                    _ if f == CF_UNICODETEXT => Kind::Text,
                    _ => continue,
                };
                let h = GetClipboardData(f);
                if h.is_null() { continue; }
                let p = GlobalLock(h) as *const u8;
                if p.is_null() { continue; }
                let len = GlobalSize(h);
                let bytes = if f == CF_UNICODETEXT {
                    let w = std::slice::from_raw_parts(p as *const u16, len / 2);
                    String::from_utf16_lossy(&w[..w.iter().position(|c| *c == 0).unwrap_or(w.len())]).into_bytes()
                } else {
                    std::slice::from_raw_parts(p, len).to_vec()
                };
                GlobalUnlock(h);
                out.push(Raw { kind, bytes });
            }
            CloseClipboard();
        }
        (ai, out)
    }
}

#[cfg(target_os = "linux")]
mod os {
    use super::{Kind, Raw};
    use std::hash::{Hash, Hasher};

    const TARGETS: [(&str, Kind); 5] = [("image/svg+xml", Kind::Svg), ("image/x-inkscape-svg", Kind::Svg), ("application/pdf", Kind::Pdf), ("image/png", Kind::Png), ("UTF8_STRING", Kind::Text)];

    /// GTK doesn't count changes: what's there stands for it.
    pub fn stamp() -> Option<u64> {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        for r in read().1 { r.bytes.hash(&mut h); }
        Some(h.finish())
    }

    pub fn read() -> (bool, Vec<Raw>) {
        let c = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
        let there: Vec<String> = c.wait_for_targets().unwrap_or_default().iter().map(|a| a.name().to_string()).collect();
        let out = TARGETS
            .iter()
            .filter(|(n, _)| there.iter().any(|t| t == n))
            .filter_map(|(n, kind)| Some(Raw { kind: *kind, bytes: c.wait_for_contents(&gtk::gdk::Atom::intern(n))?.data() }))
            .collect();
        (false, out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(ai: bool, l: &[(Kind, &[u8])]) -> Vec<&'static str> {
        in_order(ai, l.iter().map(|(k, b)| Raw { kind: *k, bytes: b.to_vec() }).collect()).into_iter().map(|x| x.0).collect()
    }

    #[test]
    fn best_format_first() {
        let (pdf, svg, png): (&[u8], &[u8], &[u8]) = (b"%PDF-1.5 ...", b"<svg xmlns='x'/>", b"\x89PNG\r\n");
        assert_eq!(names(false, &[(Kind::Png, png), (Kind::Pdf, pdf), (Kind::Svg, svg)]), ["svg", "pdf", "png"]);
        // Illustrator's SVG, typed or as text, counts in points: its PDF has the true size
        assert_eq!(names(true, &[(Kind::Svg, svg), (Kind::Pdf, pdf)]), ["pdf", "svg"]);
        assert_eq!(names(true, &[(Kind::Text, svg), (Kind::Pdf, pdf)]), ["pdf", "svg"]);
        assert_eq!(names(false, &[(Kind::Text, b"<?xml version='1.0'?>\n<!-- x --><svg/>")]), ["svg"]);
        assert_eq!(names(false, &[(Kind::Text, b"hello <svg>"), (Kind::Pdf, b"nothing"), (Kind::Png, b"GIF")]), ["txt"]);
        assert_eq!(names(false, &[(Kind::Text, b"   \0"), (Kind::Pdf, b"nothing"), (Kind::Png, b"GIF")]), Vec::<&str>::new());
        assert_eq!(names(false, &[(Kind::Text, b"hello"), (Kind::Png, png)]), ["png", "txt"]);
        assert_eq!(in_order(false, vec![Raw { kind: Kind::Svg, bytes: b"<svg/>\0\0".to_vec() }])[0].1, b"<svg/>");
    }

    /// A pasteboard of its own, so the user's clipboard isn't touched.
    #[cfg(target_os = "macos")]
    #[test]
    fn reads_a_mac_pasteboard() {
        use objc2::runtime::{AnyClass, AnyObject};
        use objc2::msg_send;
        unsafe {
            let s = |t: &std::ffi::CStr| -> *mut AnyObject { msg_send![AnyClass::get(c"NSString").unwrap(), stringWithUTF8String: t.as_ptr()] };
            let p: *mut AnyObject = msg_send![AnyClass::get(c"NSPasteboard").unwrap(), pasteboardWithUniqueName];
            let _: isize = msg_send![p, clearContents];
            for (t, d) in [(c"com.adobe.illustrator.aicb", &b"x"[..]), (c"com.adobe.pdf", b"%PDF-1.5"), (c"public.utf8-plain-text", b"<svg/>")] {
                let data: *mut AnyObject = msg_send![AnyClass::get(c"NSData").unwrap(), dataWithBytes: d.as_ptr() as *const std::ffi::c_void, length: d.len()];
                let _: objc2::runtime::Bool = msg_send![p, setData: data, forType: s(t)];
            }
            let (ai, found) = os::read_from(p);
            assert!(ai);
            assert_eq!(in_order(ai, found), [("pdf", b"%PDF-1.5".to_vec()), ("svg", b"<svg/>".to_vec())]);
            let _: () = msg_send![p, releaseGlobally];
        }
    }
}
