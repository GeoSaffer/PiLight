//! Finding a photo's subject where the computer can't do it itself (Windows and Linux; a Mac has Apple's Vision, subject.rs).
//! The model is BiRefNet lite (Peng Zheng and others, MIT), made to look at 512 x 512 pixels, with its weights in 8 bits. It
//! runs in Microsoft's ONNX Runtime (MIT), which comes with PiLight (scripts/fetch-engine.mjs). The model is downloaded once,
//! after PiLight has asked (src/lib/subjectModel.ts). The photo never leaves the computer.
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

const FILE: &str = "birefnet-lite-512-int8.onnx";
const URL: &str = "https://github.com/stevemakeseverything/PiLight-site/releases/download/background-model-1/birefnet-lite-512-int8.onnx";
pub const SIZE: u64 = 51141241;
const SHA256: &str = "998ed6b9cd550f105965b7d6ed48576c9e25ba55513d6b49fd319a2a7a57a08f";
/// the side of the square the model looks at
const SIDE: usize = 512;
const ENGINE: &str = if cfg!(windows) { "onnxruntime.dll" } else { "libonnxruntime.so" };

type R<T> = Result<T, String>;

/// The engine and the model on this computer, wherever they are
pub struct Finder {
    pub engine: PathBuf,
    pub model: PathBuf,
}

impl Finder {
    pub fn of(app: &tauri::AppHandle) -> Option<Self> {
        use tauri::Manager;
        let (own, data) = (app.path().resource_dir().ok()?, app.path().app_data_dir().ok()?);
        Some(Self { engine: own.join("engine").join(ENGINE), model: data.join("models").join(FILE) })
    }

    /// Is the engine here? (A PiLight built without it has none)
    pub fn can(&self) -> bool {
        self.engine.is_file()
    }

    pub fn has_model(&self) -> bool {
        std::fs::metadata(&self.model).is_ok_and(|m| m.len() == SIZE)
    }

    /// A picture file's size, and one byte a pixel: 0 for the background, 255 for the subject
    pub fn find(&self, file: &[u8]) -> R<(usize, usize, Vec<u8>)> {
        let (w, h, px) = pilight_core::raster::rgb_square(file, SIDE as u32).ok_or("The picture can't be read.")?;
        let mask = self.run(input(&px))?;
        Ok((w, h, stretch(&mask, w, h)))
    }

    /// The model takes about 2 GB while it works, so it's opened for each picture and gone after it.
    fn run(&self, x: Vec<f32>) -> R<Vec<f32>> {
        // two at a time would take twice the memory
        static ONE: Mutex<()> = Mutex::new(());
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let e = |e: ort::Error| e.to_string();
        // Microsoft's own builds report how they're used on Windows unless told not to
        let env = ort::init_from(&self.engine).map_err(|x| x.to_string())?.with_telemetry(false).build().map_err(e)?;
        // most computers count each core twice; more than eight hardly helps
        let threads = std::thread::available_parallelism().map_or(2, |n| n.get() / 2).clamp(1, 8);
        let mut s = ort::session::Session::builder(&env)
            .map_err(e)?
            .with_intra_threads(threads)
            .map_err(|x| x.to_string())?
            // the weights are turned back from 8 bits once, when it opens
            .with_config_entry("session.disable_quant_qdq", "1")
            .map_err(|x| x.to_string())?
            .with_execution_providers([ort::ep::CPU::default().with_arena_allocator(false).build()])
            .map_err(|x| x.to_string())?
            .commit_from_file(&self.model)
            .map_err(e)?;
        let x = ort::value::Tensor::from_array(([1, 3, SIDE, SIDE], x)).map_err(e)?;
        let out = s.run(ort::inputs!["input_image" => x]).map_err(e)?;
        let (_, v) = out["output_image"].try_extract_tensor::<f32>().map_err(e)?;
        if v.len() != SIDE * SIDE {
            return Err("The model gave something else.".into());
        }
        Ok(v.to_vec())
    }

    /// Fetch the model; `tell` hears how far it is, and `stop` ends it.
    pub fn download(&self, url: &str, stop: &AtomicBool, mut tell: impl FnMut(u64)) -> R<()> {
        let dir = self.model.parent().ok_or("There's no folder for the model.")?;
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let part = self.model.with_extension("part");
        let r = fetch(url, &part, stop, &mut tell);
        if r.is_ok() {
            return std::fs::rename(&part, &self.model).map_err(|e| e.to_string());
        }
        let _ = std::fs::remove_file(&part);
        r
    }
}

fn fetch(url: &str, to: &Path, stop: &AtomicBool, tell: &mut impl FnMut(u64)) -> R<()> {
    let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(10)).timeout_read(Duration::from_secs(30)).build();
    let res = agent.get(url).set("User-Agent", "PiLight").call().map_err(|e| match e {
        ureq::Error::Status(c, _) => format!("GitHub answered {c}."),
        e => format!("Couldn't reach GitHub: {e}"),
    })?;
    // never more than the model's own size, whatever is sent
    let mut from = res.into_reader().take(SIZE + 1);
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
    if done != SIZE || sum != SHA256 {
        return Err("The download was cut short or changed on its way. Try again.".into());
    }
    tell(done);
    Ok(())
}

/// Red, green and blue as the model was taught with them, one color after the other
fn input(px: &[u8]) -> Vec<f32> {
    const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
    const SPREAD: [f32; 3] = [0.229, 0.224, 0.225];
    (0..3).flat_map(|c| px.iter().skip(c).step_by(3).map(move |v| (*v as f32 / 255.0 - MEAN[c]) / SPREAD[c])).collect()
}

/// The model's square, at the picture's own size
fn stretch(m: &[f32], w: usize, h: usize) -> Vec<u8> {
    let at = |i: usize, n: usize| {
        let p = ((i as f32 + 0.5) * SIDE as f32 / n as f32 - 0.5).clamp(0.0, SIDE as f32 - 1.0);
        let a = p as usize;
        (a, (a + 1).min(SIDE - 1), p - a as f32)
    };
    let across: Vec<_> = (0..w).map(|x| at(x, w)).collect();
    let mut out = Vec::with_capacity(w * h);
    for y in 0..h {
        let (a, b, k) = at(y, h);
        let (a, b) = (&m[a * SIDE..][..SIDE], &m[b * SIDE..][..SIDE]);
        out.extend(across.iter().map(|&(l, r, f)| {
            let (top, low) = (a[l] + (a[r] - a[l]) * f, b[l] + (b[r] - b[l]) * f);
            ((top + (low - top) * k).clamp(0.0, 1.0) * 255.0).round() as u8
        }));
    }
    out
}

static STOP: AtomicBool = AtomicBool::new(false);

/// Can photos' subjects be found: "ready", "model" (once the model is downloaded) or "no"?
pub fn state(app: &tauri::AppHandle) -> &'static str {
    match Finder::of(app) {
        Some(f) if f.can() => if f.has_model() { "ready" } else { "model" },
        _ => "no",
    }
}

/// Download the model; the page hears how far it is
pub async fn download(app: tauri::AppHandle) -> R<()> {
    use tauri::Emitter;
    STOP.store(false, Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || {
        #[allow(unused_mut)]
        let mut url = URL.to_string();
        // debug builds can fetch it from somewhere else, to try this without the internet
        #[cfg(debug_assertions)]
        if let Ok(u) = std::env::var("PILIGHT_MODEL_URL") {
            url = u;
        }
        Finder::of(&app).ok_or("There's no folder for the model.")?.download(&url, &STOP, |done| {
            let _ = app.emit("subject-model", done);
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn stop() {
    STOP.store(true, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors_go_in_one_after_the_other_and_the_answer_comes_back_at_the_pictures_size() {
        let x = input(&[255, 0, 0, 0, 255, 0]);
        assert_eq!(x.len(), 6);
        assert!(x[0] > 2.0 && x[1] < -2.0 && x[3] > 2.0, "{x:?}");
        let mut m = vec![0.0; SIDE * SIDE];
        for y in 0..SIDE { for x in SIDE / 2..SIDE { m[y * SIDE + x] = 1.0; } }
        let out = stretch(&m, 100, 30);
        assert_eq!((out.len(), out[0], out[48], out[51], out[99], out[29 * 100 + 99]), (3000, 0, 0, 255, 255, 255));
    }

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
        let f = Finder { engine: PathBuf::new(), model: dir.join(FILE) };
        assert!(f.download(&url, &AtomicBool::new(false), |_| {}).unwrap_err().contains("Try again"));
        t.join().unwrap();
        assert!(!f.has_model() && std::fs::read_dir(&dir).unwrap().next().is_none());
        std::fs::remove_dir(&dir).unwrap();
    }

    /// PILIGHT_ENGINE=… PILIGHT_MODEL=… PILIGHT_PHOTO=… (and PILIGHT_MASK=… to keep what it found)
    /// cargo test -p pilight the_model_finds -- --ignored --nocapture
    #[test]
    #[ignore = "needs the engine, the model and a photo"]
    fn the_model_finds_the_subject_of_a_photo() {
        let v = |n: &str| std::env::var(n).unwrap_or_else(|_| panic!("{n}"));
        let f = Finder { engine: v("PILIGHT_ENGINE").into(), model: v("PILIGHT_MODEL").into() };
        // PILIGHT_MODEL_URL=… tries the download too
        if let Ok(url) = std::env::var("PILIGHT_MODEL_URL") {
            let mut told = 0;
            f.download(&url, &AtomicBool::new(false), |n| told = n).unwrap();
            assert_eq!(told, SIZE);
        }
        assert!(f.can() && f.has_model());
        let t = std::time::Instant::now();
        let (w, h, m) = f.find(&std::fs::read(v("PILIGHT_PHOTO")).unwrap()).unwrap();
        assert_eq!(m.len(), w * h);
        println!("{w} x {h}, {}% is the subject, {:.1} s", m.iter().map(|v| *v as usize).sum::<usize>() * 100 / 255 / m.len(), t.elapsed().as_secs_f32());
        if let Ok(to) = std::env::var("PILIGHT_MASK") {
            std::fs::write(to, [format!("P5 {w} {h} 255\n").into_bytes(), m].concat()).unwrap();
        }
    }
}
