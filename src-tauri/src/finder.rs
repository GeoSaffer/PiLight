//! Finding a photo's subject where the computer can't do it itself (Windows and Linux; a Mac has Apple's Vision, subject.rs).
//! The model is BiRefNet lite (Peng Zheng and others, MIT), made to look at 512 x 512 pixels, with its weights in 8 bits. It
//! runs in Microsoft's ONNX Runtime (MIT), which comes with PiLight (scripts/fetch-engine.mjs). The model is downloaded once,
//! after PiLight has asked (src/lib/models.ts). The photo never leaves the computer.
use crate::models::Model;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const MODEL: Model = Model {
    file: "birefnet-lite-512-int8.onnx",
    url: "https://github.com/stevemakeseverything/PiLight-site/releases/download/background-model-1/birefnet-lite-512-int8.onnx",
    size: 51141241,
    sha256: "998ed6b9cd550f105965b7d6ed48576c9e25ba55513d6b49fd319a2a7a57a08f",
};
/// the side of the square the model looks at
const SIDE: usize = 512;
pub const ENGINE: &str = if cfg!(windows) { "onnxruntime.dll" } else { "libonnxruntime.so" };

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
        Some(Self { engine: own.join("engine").join(ENGINE), model: data.join("models").join(MODEL.file) })
    }

    /// Is the engine here? (A PiLight built without it has none)
    pub fn can(&self) -> bool {
        self.engine.is_file()
    }

    pub fn has_model(&self) -> bool {
        MODEL.is(&self.model)
    }

    /// A picture file's size, and one byte a pixel: 0 for the background, 255 for the subject
    pub fn find(&self, file: &[u8]) -> R<(usize, usize, Vec<u8>)> {
        let (w, h, px) = pilight_core::raster::rgb_square(file, SIDE as u32).ok_or("The image can't be read.")?;
        let mask = self.run(input(&px))?;
        Ok((w, h, stretch(&mask, w, h)))
    }

    /// The model takes about 2 GB while it works, so it's opened for each picture and gone after it.
    fn run(&self, x: Vec<f32>) -> R<Vec<f32>> {
        let _one = one();
        let e = |e: ort::Error| e.to_string();
        let mut s = open(&self.engine, &self.model)?;
        let x = ort::value::Tensor::from_array(([1, 3, SIDE, SIDE], x)).map_err(e)?;
        let out = s.run(ort::inputs!["input_image" => x]).map_err(e)?;
        let (_, v) = out["output_image"].try_extract_tensor::<f32>().map_err(e)?;
        if v.len() != SIDE * SIDE {
            return Err("The model gave something else.".into());
        }
        Ok(v.to_vec())
    }
}

/// One model at a time: two would take twice the memory
pub fn one() -> std::sync::MutexGuard<'static, ()> {
    static ONE: Mutex<()> = Mutex::new(());
    ONE.lock().unwrap_or_else(|e| e.into_inner())
}

/// A model, ready to run
pub fn open(engine: &Path, model: &Path) -> R<ort::session::Session> {
    let e = |e: ort::Error| e.to_string();
    // it starts once, and stays: a second one is refused for as long as PiLight runs
    static ENGINE: Mutex<Option<ort::environment::Environment>> = Mutex::new(None);
    let mut kept = ENGINE.lock().unwrap_or_else(|e| e.into_inner());
    if kept.is_none() {
        // Microsoft's own builds report how they're used on Windows unless told not to
        *kept = Some(ort::init_from(engine).map_err(|x| x.to_string())?.with_telemetry(false).build().map_err(e)?);
    }
    let env = kept.clone().ok_or("The engine didn't start.")?;
    // most computers count each core twice; more than eight hardly helps
    let threads = std::thread::available_parallelism().map_or(2, |n| n.get() / 2).clamp(1, 8);
    ort::session::Session::builder(&env)
        .map_err(e)?
        .with_intra_threads(threads)
        .map_err(|x| x.to_string())?
        // weights in 8 bits are turned back once, when it opens
        .with_config_entry("session.disable_quant_qdq", "1")
        .map_err(|x| x.to_string())?
        .with_execution_providers([ort::ep::CPU::default().with_arena_allocator(false).build()])
        .map_err(|x| x.to_string())?
        .commit_from_file(model)
        .map_err(e)
}

/// Red, green and blue as both models were taught with them, one color after the other
pub fn input(px: &[u8]) -> Vec<f32> {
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

/// Can photos' subjects be found: "ready", "model" (once the model is downloaded) or "no"?
pub fn state(app: &tauri::AppHandle) -> &'static str {
    match Finder::of(app) {
        Some(f) if f.can() => if f.has_model() { "ready" } else { "model" },
        _ => "no",
    }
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
            MODEL.download(&url, &f.model, &std::sync::atomic::AtomicBool::new(false), |n| told = n).unwrap();
            assert_eq!(told, MODEL.size);
        }
        assert!(f.can() && f.has_model());
        // twice: the engine has to work for more than one photo
        f.find(&std::fs::read(v("PILIGHT_PHOTO")).unwrap()).unwrap();
        let t = std::time::Instant::now();
        let (w, h, m) = f.find(&std::fs::read(v("PILIGHT_PHOTO")).unwrap()).unwrap();
        assert_eq!(m.len(), w * h);
        println!("{w} x {h}, {}% is the subject, {:.1} s", m.iter().map(|v| *v as usize).sum::<usize>() * 100 / 255 / m.len(), t.elapsed().as_secs_f32());
        if let Ok(to) = std::env::var("PILIGHT_MASK") {
            std::fs::write(to, [format!("P5 {w} {h} 255\n").into_bytes(), m].concat()).unwrap();
        }
    }
}
