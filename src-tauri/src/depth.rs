//! How far away each place in a photo is, worked out by the computer itself: a photo gets depth, as for a crystal (the user,
//! 2026-12-31). The model is Depth Anything 3 Mono Large (Haotong Lin and others, Apache 2.0). On a Mac it runs in macOS's own
//! Core ML (macOS 14 and later); on Windows and Linux it runs in the engine of finder.rs. It's downloaded once, after PiLight has
//! asked (models.rs). The photo never leaves the computer.
use crate::models::Model;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

type R<T> = Result<T, String>;

/// Core ML, by Merlef: https://huggingface.co/Merlef/DA3Mono-LARGE-CoreML (made smaller: see `weights`)
#[cfg(target_os = "macos")]
const MODEL: Model = Model {
    file: "depth-anything-3-mono-large-mac.zip",
    url: "https://github.com/stevemakeseverything/PiLight-site/releases/download/depth-model-1/depth-anything-3-mono-large-mac.zip",
    size: 291073259,
    sha256: "abfe81f13de34ec1b55700d3db089261b4f7039b4c3266bf104ad825bf5096a0",
};
/// ONNX, its weights in 4 bits, by Jens Duttke: https://huggingface.co/Jens-Duttke/Depth-Anything-3-MONO-ONNX
#[cfg(not(target_os = "macos"))]
const MODEL: Model = Model {
    file: "depth-anything-3-mono-large-q4f16.onnx",
    url: "https://github.com/stevemakeseverything/PiLight-site/releases/download/depth-model-1/depth-anything-3-mono-large-q4f16.onnx",
    size: 352473291,
    sha256: "a910dddbae9572da268efba6cf3d3c0cca83cffcfabfa6b31d13debf4cab268d",
};
/// It looks at a photo as a square of this many pixels a side, whatever its shape
#[cfg(target_os = "macos")]
const SIDE: usize = 504;
#[cfg(not(target_os = "macos"))]
const SIDE: usize = 518;

/// How near each place is, from the farthest (0) to the nearest (1): width, height, and row by row
type Depth = (usize, usize, Vec<f32>);

#[derive(serde::Serialize)]
pub struct Found {
    width: usize,
    height: usize,
    /// base64, two bytes a pixel, the lower one first: 0 for the farthest, 65535 for the nearest
    near: String,
}

/// For plugins (`ui.depth`, src/lib/plugins/pictures.ts). None: this computer can't, or the model isn't there.
#[tauri::command]
pub async fn find_depth(app: tauri::AppHandle, data: String) -> R<Option<Found>> {
    use base64::Engine;
    let e = base64::engine::general_purpose::STANDARD;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(f) = Finder::of(&app).filter(|f| f.can() && f.has_model()) else { return Ok(None) };
        let (width, height, v) = f.find(&e.decode(data).map_err(|e| e.to_string())?)?;
        let near = e.encode(v.iter().flat_map(|v| ((v * 65535.0).round() as u16).to_le_bytes()).collect::<Vec<u8>>());
        Ok(Some(Found { width, height, near }))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// "ready", "model" (once the model is downloaded) or "no"?
pub fn state(app: &tauri::AppHandle) -> &'static str {
    match Finder::of(app) {
        Some(f) if f.can() => if f.has_model() { "ready" } else { "model" },
        _ => "no",
    }
}

/// From how far away each place of the model's square is, to how near each place of the photo is, 0…1. The photo is `wide` by `high`;
/// what comes back has its shape, and about as many pixels as the square.
fn nearness(wide: usize, high: usize, far: Vec<f32>) -> R<Depth> {
    if far.len() != SIDE * SIDE || far.iter().any(|x| x.is_nan()) {
        return Err("The model gave something else.".into());
    }
    let mut all = far.clone();
    all.sort_by(f32::total_cmp);
    // the sky or a wall far behind would leave next to nothing for what's in front
    let lo = all[0];
    let hi = all[all.len() - 1].min(all[all.len() / 100].max(0.01) * 5.0);
    let k = 1.0 / (hi - lo).max(1e-6);
    let near = |x: usize, y: usize| if hi > lo { 1.0 - ((far[y * SIDE + x] - lo) * k).clamp(0.0, 1.0) } else { 0.0 };
    let shape = (wide.max(1) as f64 / high.max(1) as f64).sqrt().clamp(0.25, 4.0);
    let (w, h) = ((SIDE as f64 * shape).round() as usize, (SIDE as f64 / shape).round() as usize);
    let at = |i: usize, n: usize| {
        let p = ((i as f32 + 0.5) * SIDE as f32 / n as f32 - 0.5).clamp(0.0, SIDE as f32 - 1.0);
        (p as usize, (p as usize + 1).min(SIDE - 1), p.fract())
    };
    let across: Vec<_> = (0..w).map(|x| at(x, w)).collect();
    let mut v = Vec::with_capacity(w * h);
    for (a, b, t) in (0..h).map(|y| at(y, h)) {
        v.extend(across.iter().map(|&(l, r, s)| {
            let (top, low) = (near(l, a) * (1.0 - s) + near(r, a) * s, near(l, b) * (1.0 - s) + near(r, b) * s);
            top * (1.0 - t) + low * t
        }));
    }
    Ok((w, h, v))
}

/// What the model needs on this computer, wherever it is
pub struct Finder {
    #[cfg(not(target_os = "macos"))]
    engine: PathBuf,
    model: PathBuf,
}

#[cfg(not(target_os = "macos"))]
impl Finder {
    pub fn of(app: &tauri::AppHandle) -> Option<Self> {
        let f = crate::finder::Finder::of(app)?;
        Some(Self { model: f.model.with_file_name(MODEL.file), engine: f.engine })
    }
    fn can(&self) -> bool {
        self.engine.is_file()
    }
    fn has_model(&self) -> bool {
        MODEL.is(&self.model)
    }
    pub fn download(&self, url: Option<&str>, stop: &AtomicBool, tell: impl FnMut(u64)) -> R<()> {
        MODEL.download(url.unwrap_or(MODEL.url), &self.model, stop, tell)
    }
    fn find(&self, file: &[u8]) -> R<Depth> {
        let (w, h, px) = pilight_core::raster::rgb_square(file, SIDE as u32).ok_or("The image can't be read.")?;
        let _one = crate::finder::one();
        let e = |e: ort::Error| e.to_string();
        let mut s = crate::finder::open(&self.engine, &self.model)?;
        let x: Vec<half::f16> = crate::finder::input(&px).into_iter().map(half::f16::from_f32).collect();
        let x = ort::value::Tensor::from_array(([1, 3, SIDE, SIDE], x)).map_err(e)?;
        let out = s.run(ort::inputs!["input" => x]).map_err(e)?;
        let (_, v) = out["depth"].try_extract_tensor::<half::f16>().map_err(e)?;
        // this version gives 1 / (distance + 0.2), and 0 for the sky
        nearness(w, h, v.iter().map(|x| if x.to_f32() > 0.0 { 1.0 / x.to_f32() - 0.2 } else if x.is_nan() { f32::NAN } else { f32::MAX }).collect())
    }
}

#[cfg(target_os = "macos")]
impl Finder {
    pub fn of(app: &tauri::AppHandle) -> Option<Self> {
        use tauri::Manager;
        Some(Self { model: app.path().app_data_dir().ok()?.join("models").join("depth-anything-3-mono-large.mlmodelc") })
    }
    /// The model is made for macOS 14 and later, which is also when Vision learned this
    fn can(&self) -> bool {
        objc2::runtime::AnyClass::get(c"VNGenerateForegroundInstanceMaskRequest").is_some()
    }
    fn has_model(&self) -> bool {
        self.model.is_dir()
    }
    /// It comes zipped, and is made ready for this Mac once
    pub fn download(&self, url: Option<&str>, stop: &AtomicBool, tell: impl FnMut(u64)) -> R<()> {
        let zip = self.model.with_file_name(MODEL.file);
        MODEL.download(url.unwrap_or(MODEL.url), &zip, stop, tell)?;
        let r = self.unpack(&zip);
        let _ = std::fs::remove_file(&zip);
        r
    }
    fn unpack(&self, zip: &std::path::Path) -> R<()> {
        let dir = self.model.with_extension("new");
        let _ = std::fs::remove_dir_all(&dir);
        let done = std::process::Command::new("/usr/bin/ditto").args(["-x", "-k"]).arg(zip).arg(&dir).output().map_err(|e| e.to_string())?;
        let r = if done.status.success() {
            let package = dir.join("DA3MonoLarge504.mlpackage");
            weights::unpack(&package.join(weights::PACKED), &package.join(weights::WHOLE)).and_then(|_| mac::compile(&package)).and_then(|made| {
                // both are on the same disk, but that's not promised
                std::fs::rename(&made, &self.model).or_else(|_| {
                    let ok = std::process::Command::new("/usr/bin/ditto").arg(&made).arg(&self.model).status().is_ok_and(|s| s.success());
                    let _ = std::fs::remove_dir_all(&made);
                    if ok { Ok(()) } else { let _ = std::fs::remove_dir_all(&self.model); Err("The model can't be saved.".to_string()) }
                })
            })
        } else {
            Err(String::from_utf8_lossy(&done.stderr).trim().to_string())
        };
        let _ = std::fs::remove_dir_all(&dir);
        r
    }
    fn find(&self, file: &[u8]) -> R<Depth> {
        let (w, h, px) = pilight_core::raster::rgb_square(file, SIDE as u32).ok_or("The image can't be read.")?;
        nearness(w, h, mac::run(&self.model, &px)?)
    }
}

/// The model's numbers have 16 bits each, which makes 618 MB. For the download they have 6: 32 of them in a row share the smallest one and
/// the step from one to the next. The depth stays the same within a third of a percent, nearly everywhere; with 5 bits it no longer does.
#[cfg(target_os = "macos")]
mod weights {
    use super::{mac::half, R};
    use std::io::{BufReader, BufWriter, Read, Write};
    use std::path::Path;

    pub const PACKED: &str = "Data/com.apple.CoreML/weights/weight.packed";
    pub const WHOLE: &str = "Data/com.apple.CoreML/weights/weight.bin";
    const MAGIC: &[u8; 8] = b"PLWEIGH1";
    const ROW: usize = 32;
    /// shorter lists are left as they are, in bytes
    const SHORT: usize = 65536;
    const HEAD: usize = 64;

    /// Where a list of numbers is, from what's said before it: how many bytes, and from where on
    fn list(head: &[u8; HEAD]) -> R<(usize, u64)> {
        let n = |i: usize| u64::from_le_bytes(std::array::from_fn(|k| head[i + k]));
        if head[..8] != [0xef, 0xbe, 0xad, 0xde, 1, 0, 0, 0] || n(8) % 2 != 0 || n(8) > 1 << 30 { return Err("The model's file is damaged.".into()); }
        Ok((n(8) as usize, n(16)))
    }
    fn to_half(v: f32) -> u16 {
        let (sign, a) = (if v < 0.0 { 0x8000 } else { 0 }, v.abs());
        if a < 2f32.powi(-14) { return sign | (a * 2f32.powi(24)).round() as u16; }
        let e = (a.to_bits() >> 23) as i32 - 127;
        sign | ((((e + 15) as u16) << 10) + ((a / 2f32.powi(e) - 1.0) * 1024.0).round() as u16)
    }

    pub fn unpack(from: &Path, to: &Path) -> R<()> {
        let e = |e: std::io::Error| e.to_string();
        let mut f = BufReader::with_capacity(1 << 20, std::fs::File::open(from).map_err(e)?);
        let mut o = BufWriter::with_capacity(1 << 20, std::fs::File::create(to).map_err(e)?);
        let (mut magic, mut head) = ([0; 8], [0; HEAD]);
        f.read_exact(&mut magic).map_err(e)?;
        f.read_exact(&mut head).map_err(e)?;
        if &magic != MAGIC { return Err("The model's file is damaged.".into()); }
        o.write_all(&head).map_err(e)?;
        let mut at = HEAD as u64;
        for _ in 0..u32::from_le_bytes([head[0], head[1], head[2], head[3]]) {
            let mut head = [0; HEAD];
            f.read_exact(&mut head).map_err(e)?;
            let (size, start) = list(&head)?;
            if start != at + HEAD as u64 { return Err("The model's file is damaged.".into()); }
            o.write_all(&head).map_err(e)?;
            if size < SHORT {
                let mut v = vec![0; size];
                f.read_exact(&mut v).map_err(e)?;
                o.write_all(&v).map_err(e)?;
            } else {
                let mut left = size / 2;
                while left > 0 {
                    let n = left.min(ROW);
                    let mut b = [0u8; 4 + ROW * 6 / 8];
                    let b = &mut b[..4 + (n * 6).div_ceil(8)];
                    f.read_exact(b).map_err(e)?;
                    let (lo, step) = (half(u16::from_le_bytes([b[0], b[1]])), half(u16::from_le_bytes([b[2], b[3]])));
                    let mut out = [0u8; ROW * 2];
                    for i in 0..n {
                        let (k, bit) = (4 + i * 6 / 8, i * 6 % 8);
                        let two = b[k] as u16 | (b.get(k + 1).copied().unwrap_or(0) as u16) << 8;
                        out[i * 2..i * 2 + 2].copy_from_slice(&to_half(lo + (two >> bit & 63) as f32 * step).to_le_bytes());
                    }
                    o.write_all(&out[..n * 2]).map_err(e)?;
                    left -= n;
                }
            }
            // each begins at a multiple of 64
            let end = start + size as u64;
            at = end.next_multiple_of(HEAD as u64);
            o.write_all(&[0; HEAD][..(at - end) as usize]).map_err(e)?;
        }
        o.flush().map_err(e)
    }

    #[cfg(test)]
    pub fn pack(whole: &[u8]) -> Vec<u8> {
        let mut o = [&MAGIC[..], &whole[..HEAD]].concat();
        let mut at = HEAD;
        for _ in 0..u32::from_le_bytes(whole[..4].try_into().unwrap()) {
            let head: [u8; HEAD] = whole[at..at + HEAD].try_into().unwrap();
            let (size, start) = list(&head).unwrap();
            let start = start as usize;
            assert_eq!(start, at + HEAD);
            o.extend(head);
            let v = &whole[start..start + size];
            if size < SHORT { o.extend(v) } else {
                for row in v.chunks(ROW * 2) {
                    let v: Vec<f32> = row.chunks(2).map(|b| half(u16::from_le_bytes([b[0], b[1]]))).collect();
                    let (lo, hi) = v.iter().fold((f32::MAX, f32::MIN), |(a, b), &x| (a.min(x), b.max(x)));
                    let lo = half(to_half(lo));
                    let step = half(to_half((hi - lo) / 63.0));
                    o.extend([to_half(lo).to_le_bytes(), to_half(step).to_le_bytes()].concat());
                    let mut bits = vec![0u8; (v.len() * 6).div_ceil(8) + 1];
                    for (i, x) in v.iter().enumerate() {
                        let q = if step > 0.0 { ((x - lo) / step).round().clamp(0.0, 63.0) as u16 } else { 0 } << (i * 6 % 8);
                        bits[i * 6 / 8] |= q as u8;
                        bits[i * 6 / 8 + 1] |= (q >> 8) as u8;
                    }
                    bits.pop();
                    o.extend(bits);
                }
            }
            at = (start + size).next_multiple_of(HEAD);
        }
        o
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn packed_and_unpacked_is_nearly_the_same() {
            let mut whole = vec![0u8; HEAD];
            whole[0] = 2;
            for n in [33usize, 40_001] {
                let start = (whole.len() + HEAD) as u64;
                whole.extend([&[0xef, 0xbe, 0xad, 0xde, 1, 0, 0, 0][..], &(n as u64 * 2).to_le_bytes(), &start.to_le_bytes(), &[0; 40]].concat());
                whole.extend((0..n).flat_map(|i| to_half((i as f32 * 0.7).sin() * 0.3).to_le_bytes()));
                whole.resize(whole.len().next_multiple_of(HEAD), 0);
            }
            let dir = std::env::temp_dir().join(format!("pilight-weights-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let (a, b) = (dir.join("a"), dir.join("b"));
            let packed = pack(&whole);
            assert!(packed.len() < whole.len() / 2);
            std::fs::write(&a, &packed).unwrap();
            unpack(&a, &b).unwrap();
            let back = std::fs::read(&b).unwrap();
            assert_eq!(back.len(), whole.len());
            assert_eq!(back[..320], whole[..320]);
            for (x, y) in back[320..].chunks(2).zip(whole[320..].chunks(2)) {
                let v = |b: &[u8]| half(u16::from_le_bytes([b[0], b[1]]));
                assert!((v(x) - v(y)).abs() < 0.006, "{} {}", v(x), v(y));
            }
            std::fs::write(&a, &packed[..packed.len() - 9]).unwrap();
            assert!(unpack(&a, &b).is_err());
            std::fs::write(&a, [&[0u8; 99][..], &packed].concat()).unwrap();
            assert!(unpack(&a, &b).is_err());
            std::fs::remove_dir_all(&dir).unwrap();
        }

        /// How the file to download is made: PILIGHT_PACKAGE=…/DA3MonoLarge504.mlpackage cargo test -p pilight pack_the_model -- --ignored,
        /// then `ditto -c -k --keepParent` on the package
        #[test]
        #[ignore = "needs the model"]
        fn pack_the_model() {
            let dir = std::path::PathBuf::from(std::env::var("PILIGHT_PACKAGE").unwrap());
            std::fs::write(dir.join(PACKED), pack(&std::fs::read(dir.join(WHOLE)).unwrap())).unwrap();
            std::fs::remove_file(dir.join(WHOLE)).unwrap();
        }
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::rc::{autoreleasepool, Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::msg_send;
    use std::ffi::{c_void, CString};
    use super::SIDE;
    use std::path::{Path, PathBuf};

    #[link(name = "CoreML", kind = "framework")]
    unsafe extern "C" {}
    /// MLMultiArrayDataTypeFloat32 and Float16
    const WHOLES: isize = 65568;
    const HALVES: isize = 65552;

    type Any = Retained<AnyObject>;
    fn class(name: &std::ffi::CStr) -> Result<&'static AnyClass, String> {
        AnyClass::get(name).ok_or_else(|| "This macOS can't run the model.".to_string())
    }
    unsafe fn words(s: &str) -> Result<Any, String> {
        let c = CString::new(s).map_err(|e| e.to_string())?;
        unsafe { Ok(msg_send![class(c"NSString")?, stringWithUTF8String: c.as_ptr()]) }
    }
    unsafe fn place(p: &Path) -> Result<Any, String> {
        let s = unsafe { words(p.to_str().ok_or("The model's folder has a name that can't be used.")?)? };
        unsafe { Ok(msg_send![class(c"NSURL")?, fileURLWithPath: &*s]) }
    }
    unsafe fn text(s: &AnyObject) -> String {
        let c: *const std::ffi::c_char = unsafe { msg_send![s, UTF8String] };
        if c.is_null() { String::new() } else { unsafe { std::ffi::CStr::from_ptr(c) }.to_string_lossy().into_owned() }
    }
    unsafe fn why(e: *mut AnyObject) -> String {
        if e.is_null() { return "macOS couldn't run the model.".into(); }
        let s: Any = unsafe { msg_send![e, localizedDescription] };
        unsafe { text(&s) }
    }

    /// Make it ready for this Mac; gives where that is now, a temporary place
    pub fn compile(package: &Path) -> Result<PathBuf, String> {
        autoreleasepool(|_| unsafe {
            let (from, mut e) = (place(package)?, std::ptr::null_mut::<AnyObject>());
            let made: Option<Any> = msg_send![class(c"MLModel")?, compileModelAtURL: &*from, error: &mut e];
            let Some(made) = made else { return Err(why(e)) };
            let path: Any = msg_send![&*made, path];
            Ok(PathBuf::from(text(&path)))
        })
    }

    unsafe fn numbers(v: &[usize]) -> Result<Any, String> {
        let list: Any = unsafe { msg_send![class(c"NSMutableArray")?, new] };
        for &n in v {
            let n: Any = unsafe { msg_send![class(c"NSNumber")?, numberWithInteger: n as isize] };
            let _: () = unsafe { msg_send![&*list, addObject: &*n] };
        }
        Ok(list)
    }

    /// One of the model's answers, row by row
    unsafe fn answer(out: &AnyObject, name: &str) -> Result<Vec<f32>, String> {
        let no = || "The model gave something else.".to_string();
        unsafe {
            let name = words(name)?;
            let v: Option<Any> = msg_send![out, featureValueForName: &*name];
            let v = v.ok_or_else(no)?;
            let v: Option<Any> = msg_send![&*v, multiArrayValue];
            let v = v.ok_or_else(no)?;
            let (shape, strides): (Any, Any) = (msg_send![&*v, shape], msg_send![&*v, strides]);
            let list = |a: &AnyObject| -> Vec<usize> {
                let n: usize = msg_send![a, count];
                (0..n).map(|i| { let x: Any = msg_send![a, objectAtIndex: i]; let x: isize = msg_send![&*x, integerValue]; x as usize }).collect()
            };
            let (kind, from): (isize, *const c_void) = (msg_send![&*v, dataType], msg_send![&*v, dataPointer]);
            let step = list(&strides);
            if list(&shape) != [1, SIDE, SIDE] || step.len() != 3 || from.is_null() || !(kind == HALVES || kind == WHOLES) { return Err(no()); }
            // rows may lie farther apart than they are long
            Ok((0..SIDE * SIDE).map(|i| {
                let at = i / SIDE * step[1] + i % SIDE * step[2];
                if kind == HALVES { half(*(from as *const u16).add(at)) } else { *(from as *const f32).add(at) }
            }).collect())
        }
    }

    /// How far away each place is: the model's square, from red, green and blue of its size
    pub fn run(model: &Path, px: &[u8]) -> Result<Vec<f32>, String> {
        if px.len() != SIDE * SIDE * 3 { return Err("The image can't be read.".into()); }
        autoreleasepool(|_| unsafe {
            let mut e = std::ptr::null_mut::<AnyObject>();
            let setup: Any = msg_send![class(c"MLModelConfiguration")?, new];
            // the processor and the graphics: the processor alone makes the surface rough, and the Neural Engine can take most of a
            // minute to get going
            let _: () = msg_send![&*setup, setComputeUnits: 1isize];
            let url = place(model)?;
            let m: Option<Any> = msg_send![class(c"MLModel")?, modelWithContentsOfURL: &*url, configuration: &*setup, error: &mut e];
            let Some(m) = m else { return Err(why(e)) };

            let shape = numbers(&[1, 3, SIDE, SIDE])?;
            let x: Allocated<AnyObject> = msg_send![class(c"MLMultiArray")?, alloc];
            let x: Option<Any> = msg_send![x, initWithShape: &*shape, dataType: WHOLES, error: &mut e];
            let Some(x) = x else { return Err(why(e)) };
            let to: *mut c_void = msg_send![&*x, dataPointer];
            // a new one has no gaps
            let to = std::slice::from_raw_parts_mut(to as *mut f32, SIDE * SIDE * 3);
            for (i, p) in px.chunks_exact(3).enumerate() {
                for c in 0..3 { to[c * SIDE * SIDE + i] = p[c] as f32 / 255.0; }
            }

            let value: Any = msg_send![class(c"MLFeatureValue")?, featureValueWithMultiArray: &*x];
            let image = words("image")?;
            let given: Any = msg_send![class(c"NSDictionary")?, dictionaryWithObject: &*value, forKey: &*image];
            let input: Allocated<AnyObject> = msg_send![class(c"MLDictionaryFeatureProvider")?, alloc];
            let input: Option<Any> = msg_send![input, initWithDictionary: &*given, error: &mut e];
            let Some(input) = input else { return Err(why(e)) };
            let out: Option<Any> = msg_send![&*m, predictionFromFeatures: &*input, error: &mut e];
            let Some(out) = out else { return Err(why(e)) };
            let (mut far, sky) = (answer(&out, "depth")?, answer(&out, "sky")?);
            for (d, s) in far.iter_mut().zip(sky) { if s > 0.5 { *d = f32::MAX; } }
            Ok(far)
        })
    }

    /// A number in 16 bits
    pub fn half(x: u16) -> f32 {
        let (sign, power, rest) = (if x >> 15 == 1 { -1.0 } else { 1.0 }, (x >> 10 & 31) as i32, (x & 1023) as f32);
        sign * match power {
            0 => rest * 2f32.powi(-24),
            31 => if rest == 0.0 { f32::INFINITY } else { f32::NAN },
            p => (1.0 + rest / 1024.0) * 2f32.powi(p - 15),
        }
    }
    #[cfg(test)]
    #[test]
    fn numbers_in_16_bits() {
        assert_eq!([0x3c00, 0xc000, 0x3555, 0x7bff, 0x0001, 0].map(half), [1.0, -2.0, 0.33325195, 65504.0, 5.9604645e-8, 0.0]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_nearest_is_1_and_the_farthest_0() {
        // near on the left, and one place of sky
        let mut far: Vec<f32> = (0..SIDE * SIDE).map(|i| 1.0 + (i % SIDE) as f32 / (SIDE - 1) as f32).collect();
        far[SIDE - 1] = f32::MAX;
        let (w, h, v) = nearness(400, 100, far.clone()).unwrap();
        assert_eq!((w, h, v.len()), (SIDE * 2, SIDE / 2, SIDE * SIDE));
        let row = &v[(h - 1) * w..];
        assert!(row[0] == 1.0 && row.windows(2).all(|p| p[1] <= p[0]), "{} {}", row[0], row[w - 1]);
        // the sky counts as five times as far as the nearest, not as endlessly far
        assert!((row[w - 1] - 0.75).abs() < 0.02, "{}", row[w - 1]);
        assert!(v[w - 1] < 0.6);
        assert!(nearness(9, 9, vec![2.0; SIDE * SIDE]).unwrap().2.iter().all(|&x| x == 0.0));
        far[7] = f32::NAN;
        assert!(nearness(9, 9, far).is_err() && nearness(9, 9, vec![2.0]).is_err());
    }

    /// PILIGHT_MODEL_URL=… (the file to download) PILIGHT_PHOTO=… (and PILIGHT_ENGINE=… but on a Mac, and PILIGHT_DEPTH=… to keep
    /// what it found) cargo test -p pilight the_depth_of_a_photo -- --ignored --nocapture
    #[test]
    #[ignore = "needs the model and a photo"]
    fn the_depth_of_a_photo() {
        let v = |n: &str| std::env::var(n).unwrap_or_else(|_| panic!("{n}"));
        let dir = std::env::temp_dir().join(format!("pilight-depth-{}", std::process::id()));
        #[cfg(target_os = "macos")]
        let f = Finder { model: dir.join("depth.mlmodelc") };
        #[cfg(not(target_os = "macos"))]
        let f = Finder { model: dir.join(MODEL.file), engine: v("PILIGHT_ENGINE").into() };
        let mut told = 0;
        f.download(Some(&v("PILIGHT_MODEL_URL")), &AtomicBool::new(false), |n| told = n).unwrap();
        assert_eq!(told, MODEL.size);
        assert!(f.can() && f.has_model());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        for photo in v("PILIGHT_PHOTO").split(',') {
            let t = std::time::Instant::now();
            let (w, h, d) = f.find(&std::fs::read(photo).unwrap()).unwrap();
            println!("{photo}: {w} x {h}, {:.2} s, {:.3} on average", t.elapsed().as_secs_f32(), d.iter().sum::<f32>() / d.len() as f32);
            if let Ok(to) = std::env::var("PILIGHT_DEPTH") {
                let name = PathBuf::from(photo).with_extension("pgm");
                let px: Vec<u8> = d.iter().flat_map(|v| ((v * 65535.0) as u16).to_be_bytes()).collect();
                std::fs::write(PathBuf::from(to).join(name.file_name().unwrap()), [format!("P5 {w} {h} 65535\n").into_bytes(), px].concat()).unwrap();
            }
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
