//! "Install USBPcap" in Test My Laser (Windows): fetches USBPcap's own installer from its developer, checks that it's the
//! very file PiLight was tried with, and starts it. Windows asks for permission, and the person clicks through it. Nothing
//! of USBPcap comes with PiLight (its driver is GPLv2, and people who don't record another app never need it).
#![cfg_attr(not(windows), allow(dead_code))]
use std::io::Read;
use std::time::Duration;

const NAME: &str = "USBPcapSetup-1.5.4.0.exe";
const URL: &str = "https://github.com/desowin/usbpcap/releases/download/1.5.4.0/USBPcapSetup-1.5.4.0.exe";
const SIZE: usize = 195_040;
/// of the file its developer signed (Tomasz Moń, 2020-05-22)
const SHA256: &str = "87a7edf9bbbcf07b5f4373d9a192a6770d2ff3add7aa1e276e82e38582ccb622";

type R<T> = Result<T, String>;

fn genuine(file: &[u8]) -> R<()> {
    if file.len() == SIZE && crate::device_index::sha256(file) == SHA256 {
        return Ok(());
    }
    Err("The file that came isn't the USBPcap installer PiLight knows, so PiLight didn't open it. Get it from the USBPcap website instead.".into())
}

fn fetch() -> R<Vec<u8>> {
    let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(10)).timeout(Duration::from_secs(60)).https_only(true).build();
    let res = agent.get(URL).set("User-Agent", "PiLight").call().map_err(|e| match e {
        ureq::Error::Status(c, _) => format!("GitHub answered {c}."),
        e => format!("Couldn't reach GitHub: {e}"),
    })?;
    let mut file = Vec::with_capacity(SIZE);
    // never more than its own size, whatever is sent
    res.into_reader().take(SIZE as u64 + 1).read_to_end(&mut file).map_err(|e| format!("The download stopped: {e}"))?;
    genuine(&file)?;
    Ok(file)
}

/// Fetch, check and run the installer; back when its window is closed.
#[cfg(windows)]
pub fn install() -> R<()> {
    let file = fetch()?;
    // a new folder of our own each time
    let mut id = [0u8; 8];
    getrandom::getrandom(&mut id).map_err(|e| e.to_string())?;
    let dir = std::env::temp_dir().join(format!("pilight-usbpcap-{:016x}", u64::from_le_bytes(id)));
    std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
    let r = run(&dir.join(NAME), &file);
    let _ = std::fs::remove_dir_all(&dir);
    r
}
#[cfg(not(windows))]
pub fn install() -> R<()> {
    Err("USBPcap is for Windows only.".into())
}

#[cfg(windows)]
fn run(path: &std::path::Path, file: &[u8]) -> R<()> {
    use std::os::windows::{ffi::OsStrExt, fs::OpenOptionsExt};
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_CANCELLED};
    use windows_sys::Win32::System::Threading::{WaitForSingleObject, INFINITE};
    use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};

    std::fs::write(path, file).map_err(|e| e.to_string())?;
    // kept open for reading only until the installer is done, so no other program can swap the file; then checked once more
    let mut held = std::fs::OpenOptions::new().read(true).share_mode(1).open(path).map_err(|e| e.to_string())?;
    let mut again = Vec::new();
    held.read_to_end(&mut again).map_err(|e| e.to_string())?;
    genuine(&again)?;

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC;
    info.lpFile = wide.as_ptr();
    info.nShow = 1; // a normal window
    // the installer itself asks Windows for administrator rights
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        return Err(match unsafe { GetLastError() } {
            ERROR_CANCELLED => "USBPcap wasn't installed: Windows needs your permission for it.".into(),
            c => format!("Windows couldn't open the USBPcap installer (error {c}). Get it from the USBPcap website instead."),
        });
    }
    if !info.hProcess.is_null() {
        unsafe {
            WaitForSingleObject(info.hProcess, INFINITE);
            CloseHandle(info.hProcess);
        }
    }
    if laserlink::usbpcap::state() == "missing" {
        return Err("USBPcap wasn't installed. Try again when you're ready.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_known_installer_is_opened() {
        assert!(genuine(b"MZ something else").is_err());
        assert!(genuine(&vec![0; SIZE]).is_err());
        assert!(URL.ends_with(NAME));
    }

    /// `cargo test -p pilight fetches_the_real_installer -- --ignored`: downloads it and checks it; doesn't run it.
    #[test]
    #[ignore]
    fn fetches_the_real_installer() {
        assert_eq!(fetch().unwrap().len(), SIZE);
    }

    /// On Windows, signed in: opens the real installer and waits until its window is closed.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn opens_the_real_installer() {
        install().unwrap();
    }
}
