//! Models that look at photos, on this computer: each is one file, downloaded once from PiLight's own releases on GitHub, after
//! PiLight has asked (src/lib/models.ts), and kept only if it's exactly the file named in the code.
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

type R<T> = Result<T, String>;

pub struct Model {
    pub file: &'static str,
    pub url: &'static str,
    pub size: u64,
    pub sha256: &'static str,
}

impl Model {
    /// Is this it? (By its size: it was checked when it came)
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn is(&self, file: &Path) -> bool {
        std::fs::metadata(file).is_ok_and(|m| m.len() == self.size)
    }

    /// Fetch it to this file; `tell` hears how far it is, and `stop` ends it.
    pub fn download(&self, url: &str, to: &Path, stop: &AtomicBool, mut tell: impl FnMut(u64)) -> R<()> {
        let dir = to.parent().ok_or("There's no folder for the model.")?;
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let part = to.with_extension("part");
        let r = self.fetch(url, &part, stop, &mut tell);
        if r.is_ok() {
            return std::fs::rename(&part, to).map_err(|e| e.to_string());
        }
        let _ = std::fs::remove_file(&part);
        r
    }

    fn fetch(&self, url: &str, to: &Path, stop: &AtomicBool, tell: &mut impl FnMut(u64)) -> R<()> {
        let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(10)).timeout_read(Duration::from_secs(30)).build();
        let res = agent.get(url).set("User-Agent", "PiLight").call().map_err(|e| match e {
            ureq::Error::Status(c, _) => format!("GitHub answered {c}."),
            e => format!("Couldn't reach GitHub: {e}"),
        })?;
        // never more than the model's own size, whatever is sent
        let mut from = res.into_reader().take(self.size + 1);
        let mut out = std::fs::File::create(to).map_err(|e| e.to_string())?;
        let (mut buf, mut done, mut told) = (vec![0u8; 256 * 1024], 0u64, 0u64);
        let mut sum = ring::digest::Context::new(&ring::digest::SHA256);
        loop {
            if stop.load(Ordering::Relaxed) {
                return Err("Canceled.".into());
            }
            let n = from.read(&mut buf).map_err(|e| format!("The download stopped: {e}"))?;
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            sum.update(&buf[..n]);
            done += n as u64;
            if done - told > 512 * 1024 {
                told = done;
                tell(done);
            }
        }
        out.sync_all().map_err(|e| e.to_string())?;
        let sum: String = sum.finish().as_ref().iter().map(|b| format!("{b:02x}")).collect();
        if done != self.size || sum != self.sha256 {
            return Err("The download was cut short or changed on its way. Try again.".into());
        }
        tell(done);
        Ok(())
    }
}

static STOP: AtomicBool = AtomicBool::new(false);

/// "ready", "model" (once it's downloaded) or "no" (not on this computer). `kind`: "subject" (what a photo shows) or "depth"
#[tauri::command]
pub fn model_state(app: tauri::AppHandle, kind: &str) -> &'static str {
    match kind {
        "depth" => crate::depth::state(&app),
        #[cfg(not(target_os = "macos"))]
        "subject" => crate::finder::state(&app),
        // a Mac finds it by itself
        #[cfg(target_os = "macos")]
        "subject" => "ready",
        _ => "no",
    }
}

/// The page hears how far it is ("model-download", in bytes)
#[tauri::command]
pub async fn model_download(app: tauri::AppHandle, kind: String) -> R<()> {
    use tauri::Emitter;
    STOP.store(false, Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || {
        let a = app.clone();
        let tell = move |done: u64| { let _ = a.emit("model-download", done); };
        // debug builds can fetch it from somewhere else, to try this without the internet
        #[cfg(debug_assertions)]
        let other = std::env::var("PILIGHT_MODEL_URL").ok();
        #[cfg(not(debug_assertions))]
        let other: Option<String> = None;
        let none = "There's no folder for the model.";
        match kind.as_str() {
            "depth" => crate::depth::Finder::of(&app).ok_or(none)?.download(other.as_deref(), &STOP, tell),
            #[cfg(not(target_os = "macos"))]
            "subject" => {
                let (m, f) = (&crate::finder::MODEL, crate::finder::Finder::of(&app).ok_or(none)?);
                m.download(other.as_deref().unwrap_or(m.url), &f.model, &STOP, tell)
            }
            _ => Ok(()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn model_stop() {
    STOP.store(true, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// From this computer to itself: what isn't the model is refused, and nothing is left behind.
    #[test]
    fn a_download_that_is_not_the_model_is_not_kept() {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/m", server.local_addr().unwrap());
        let t = std::thread::spawn(move || {
            let (mut s, _) = server.accept().unwrap();
            let _ = s.read(&mut [0u8; 2048]);
            let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello");
        });
        let dir = std::env::temp_dir().join(format!("pilight-model-{}", std::process::id()));
        let (m, to) = (Model { file: "m.onnx", url: "", size: 5, sha256: "00" }, dir.join("m.onnx"));
        assert!(m.download(&url, &to, &AtomicBool::new(false), |_| {}).unwrap_err().contains("Try again"));
        t.join().unwrap();
        assert!(!m.is(&to) && std::fs::read_dir(&dir).unwrap().next().is_none());
        std::fs::remove_dir(&dir).unwrap();
    }
}
