//! What a photo shows, found by the computer itself: macOS 14 and later can tell a picture's subject from its background
//! (Apple's Vision, as in "Copy Subject" in Photos). On Windows and Linux PiLight brings its own (finder.rs). Nothing leaves
//! the computer.

/// The subject of a picture (a PNG or JPEG file's bytes): its size and one byte a pixel, 0 for the background and 255 for the
/// subject; all 0 when it finds none. None: this computer can't.
#[cfg(target_os = "macos")]
pub fn find(file: &[u8]) -> Option<(usize, usize, Vec<u8>)> {
    mac::find(file)
}

#[derive(serde::Serialize)]
pub struct Subject {
    width: usize,
    height: usize,
    /// base64, one byte a pixel
    mask: String,
}

/// For plugins (`design.subject`, src/lib/plugins/pictures.ts)
#[tauri::command]
pub async fn find_subject(app: tauri::AppHandle, data: String) -> Result<Option<Subject>, String> {
    use base64::Engine;
    let e = base64::engine::general_purpose::STANDARD;
    tauri::async_runtime::spawn_blocking(move || {
        let file = e.decode(data).map_err(|e| e.to_string())?;
        #[cfg(target_os = "macos")]
        let found = {
            let _ = app;
            find(&file)
        };
        #[cfg(not(target_os = "macos"))]
        let found = match crate::finder::Finder::of(&app).filter(|f| f.can() && f.has_model()) {
            Some(f) => Some(f.find(&file)?),
            None => None,
        };
        Ok(found.map(|(width, height, mask)| Subject { width, height, mask: e.encode(mask) }))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Can it be found: "ready", "model" (once PiLight's model is downloaded) or "no"? A Mac needs no model.
#[tauri::command]
pub fn subject_finder(app: tauri::AppHandle) -> &'static str {
    #[cfg(not(target_os = "macos"))]
    return crate::finder::state(&app);
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        "ready"
    }
}

#[tauri::command]
pub async fn subject_model_download(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    crate::finder::download(app).await?;
    #[cfg(target_os = "macos")]
    let _ = app;
    Ok(())
}

#[tauri::command]
pub fn subject_model_stop() {
    #[cfg(not(target_os = "macos"))]
    crate::finder::stop();
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::rc::{autoreleasepool, Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{msg_send, Encoding, RefEncode};
    use std::ffi::c_void;

    #[repr(C)]
    struct PixelBuffer([u8; 0]);
    unsafe impl RefEncode for PixelBuffer {
        const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("__CVBuffer", &[]));
    }
    #[link(name = "Vision", kind = "framework")]
    unsafe extern "C" {}
    #[link(name = "CoreVideo", kind = "framework")]
    unsafe extern "C" {
        fn CVPixelBufferLockBaseAddress(b: *mut PixelBuffer, flags: u64) -> i32;
        fn CVPixelBufferUnlockBaseAddress(b: *mut PixelBuffer, flags: u64) -> i32;
        fn CVPixelBufferGetBaseAddress(b: *mut PixelBuffer) -> *const u8;
        fn CVPixelBufferGetBytesPerRow(b: *mut PixelBuffer) -> usize;
        fn CVPixelBufferGetWidth(b: *mut PixelBuffer) -> usize;
        fn CVPixelBufferGetHeight(b: *mut PixelBuffer) -> usize;
        fn CVPixelBufferGetPixelFormatType(b: *mut PixelBuffer) -> u32;
        fn CVPixelBufferRelease(b: *mut PixelBuffer);
    }
    const READ_ONLY: u64 = 1;
    /// kCVPixelFormatType_OneComponent32Float
    const FLOATS: u32 = u32::from_be_bytes(*b"L00f");

    pub fn find(file: &[u8]) -> Option<(usize, usize, Vec<u8>)> {
        // before macOS 14 there's no such request
        let request = AnyClass::get(c"VNGenerateForegroundInstanceMaskRequest")?;
        let (handler, data, array, dictionary) = (AnyClass::get(c"VNImageRequestHandler")?, AnyClass::get(c"NSData")?, AnyClass::get(c"NSArray")?, AnyClass::get(c"NSDictionary")?);
        let no_error = std::ptr::null_mut::<*mut AnyObject>();
        autoreleasepool(|_| unsafe {
            let data: Retained<AnyObject> = msg_send![data, dataWithBytes: file.as_ptr() as *const c_void, length: file.len()];
            let options: Retained<AnyObject> = msg_send![dictionary, dictionary];
            let handler: Allocated<AnyObject> = msg_send![handler, alloc];
            let handler: Option<Retained<AnyObject>> = msg_send![handler, initWithData: &*data, options: &*options];
            let handler = handler?;
            let request: Retained<AnyObject> = msg_send![request, new];
            let requests: Retained<AnyObject> = msg_send![array, arrayWithObject: &*request];
            let done: Bool = msg_send![&*handler, performRequests: &*requests, error: no_error];
            if !done.as_bool() {
                return None;
            }
            let results: Option<Retained<AnyObject>> = msg_send![&*request, results];
            let first: Option<Retained<AnyObject>> = match &results {
                Some(r) => msg_send![&**r, firstObject],
                None => None,
            };
            // it looked, and found nothing that stands out
            let Some(found) = first else { return size(file).map(|(w, h)| (w, h, vec![0; w * h])) };
            let all: Retained<AnyObject> = msg_send![&*found, allInstances];
            let mask: *mut PixelBuffer = msg_send![&*found, generateScaledMaskForImageForInstances: &*all, fromRequestHandler: &*handler, error: no_error];
            if mask.is_null() {
                return None;
            }
            let r = read(mask);
            CVPixelBufferRelease(mask);
            r
        })
    }

    fn size(file: &[u8]) -> Option<(usize, usize)> {
        pilight_core::raster::decode_gray(file).ok().map(|i| (i.w, i.h))
    }

    unsafe fn read(b: *mut PixelBuffer) -> Option<(usize, usize, Vec<u8>)> {
        unsafe {
            if CVPixelBufferGetPixelFormatType(b) != FLOATS || CVPixelBufferLockBaseAddress(b, READ_ONLY) != 0 {
                return None;
            }
            let (w, h, row, from) = (CVPixelBufferGetWidth(b), CVPixelBufferGetHeight(b), CVPixelBufferGetBytesPerRow(b), CVPixelBufferGetBaseAddress(b));
            let out = (!from.is_null()).then(|| {
                let mut out = Vec::with_capacity(w * h);
                for y in 0..h {
                    let line = std::slice::from_raw_parts(from.add(y * row) as *const f32, w);
                    out.extend(line.iter().map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8));
                }
                out
            });
            CVPixelBufferUnlockBaseAddress(b, READ_ONLY);
            out.map(|o| (w, h, o))
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    /// Any photo (and PILIGHT_MASK=… for a file to put what it found in): PILIGHT_PHOTO=… cargo test -p pilight finds_the_subject -- --ignored --nocapture
    #[test]
    #[ignore = "needs a photo"]
    fn finds_the_subject_of_a_photo() {
        let (w, h, m) = super::find(&std::fs::read(std::env::var("PILIGHT_PHOTO").unwrap()).unwrap()).expect("macOS 14 or later");
        assert_eq!(m.len(), w * h);
        if let Ok(to) = std::env::var("PILIGHT_MASK") {
            std::fs::write(to, &m).unwrap();
        }
        println!("{w} x {h}, {}% is the subject", m.iter().map(|v| *v as usize).sum::<usize>() * 100 / 255 / m.len());
    }

    #[test]
    fn a_file_that_is_no_picture_is_no_trouble() {
        assert!(super::find(b"not a picture").is_none());
    }
}
