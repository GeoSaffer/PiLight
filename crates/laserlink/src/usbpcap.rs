//! Recording what another app sends a laser over USB, on Windows (the user, 2026-12-30: "we really should build the
//! equivalent of wireshark into our tool"). Windows' own USB trace leaves the data out, so this uses USBPcap
//! (https://desowin.org/usbpcap/), a small free driver the person installs once; it isn't part of PiLight. Its own
//! program, USBPcapCMD.exe, does the recording and asks Windows for administrator rights itself. PiLight starts it for
//! the laser's own USB address only, so a keyboard on the same hub isn't recorded, and reads what it writes.
//!
//! The format and the hub question are from USBPcap's published header, USBPcap.h. No code taken from it.

use std::collections::HashSet;

/// Set in a recording's first line, so `readable` shows USB data as bytes, whatever they look like.
pub const RAW: &str = "USB recording: ";

/// One USB transfer, going out or coming back.
#[derive(Debug, PartialEq)]
pub struct Packet {
    pub irp: u64,
    pub status: u32,
    /// the answer from the USB controller; false: the question to it
    pub done: bool,
    pub endpoint: u8,
    pub transfer: u8,
    /// control transfers: 0 is the setup
    pub stage: u8,
    pub data: Vec<u8>,
}

/// Takes USBPcapCMD's output (a .pcap file) apart as it comes in.
#[derive(Default)]
pub struct Reader {
    buf: Vec<u8>,
    begun: bool,
}

impl Reader {
    /// The recording has started (its heading is in).
    pub fn begun(&self) -> bool {
        self.begun
    }

    pub fn feed(&mut self, more: &[u8]) -> Result<Vec<Packet>, String> {
        self.buf.extend_from_slice(more);
        let (mut at, mut out) = (0, Vec::new());
        let u32_at = |b: &[u8], i: usize| u32::from_le_bytes(b[i..i + 4].try_into().unwrap());
        if !self.begun {
            if self.buf.len() < 24 {
                return Ok(out);
            }
            // the usual .pcap heading, link type 249 (USBPcap)
            if u32_at(&self.buf, 0) != 0xa1b2_c3d4 || u32_at(&self.buf, 20) != 249 {
                return Err("USBPcap sent something PiLight can't read.".into());
            }
            (self.begun, at) = (true, 24);
        }
        while self.buf.len() >= at + 16 {
            let n = u32_at(&self.buf, at + 8) as usize;
            if n > 256 << 20 {
                return Err("USBPcap sent something PiLight can't read.".into());
            }
            let Some(p) = self.buf.get(at + 16..at + 16 + n) else { break };
            at += 16 + n;
            // the packed header: length 2, request id 8, status 4, function 2, info 1, bus 2, device 2, endpoint 1, transfer 1, data length 4
            if p.len() < 27 {
                continue;
            }
            let head = u16::from_le_bytes([p[0], p[1]]) as usize;
            let Some(data) = p.get(head.max(27)..) else { continue };
            out.push(Packet {
                irp: u64::from_le_bytes(p[2..10].try_into().unwrap()),
                status: u32_at(p, 10),
                done: p[16] & 1 != 0,
                endpoint: p[21],
                transfer: p[22],
                stage: if head > 27 { p[27] } else { 0 },
                data: data.to_vec(),
            });
        }
        self.buf.drain(..at);
        Ok(out)
    }
}

/// What a transfer says, for the recording.
#[derive(Debug, PartialEq)]
pub enum Said {
    To(Vec<u8>),
    From(Vec<u8>),
    Trouble(String),
}

/// Follows control requests from their question to their answer.
#[derive(Default)]
pub struct Talk {
    /// vendor and class requests waiting for their answer
    asked: HashSet<u64>,
}

impl Talk {
    /// None for what says nothing about the laser: Windows' own requests (names, serial numbers) and empty answers.
    pub fn said(&mut self, p: Packet) -> Option<Said> {
        const CONTROL: u8 = 2;
        // stopped by the app or by unplugging: every app does this when it closes
        const CANCELED: u32 = 0xC001_0000;
        if p.transfer == CONTROL {
            if !p.done {
                // bits 5 and 6: 0 is a standard request
                if p.data.len() < 8 || p.data[0] & 0x60 == 0 {
                    return None;
                }
                self.asked.insert(p.irp);
                return Some(Said::To(p.data));
            }
            if !self.asked.remove(&p.irp) {
                return None;
            }
        }
        if p.done && p.status != 0 && p.status != CANCELED {
            return Some(Said::Trouble(format!("endpoint {:02x}: USB error {:#010x}", p.endpoint, p.status)));
        }
        if p.data.is_empty() || p.transfer > 3 {
            return None;
        }
        match (p.done, p.transfer == CONTROL || p.endpoint & 0x80 != 0) {
            (false, false) => Some(Said::To(p.data)),
            (true, true) => Some(Said::From(p.data)),
            _ => None,
        }
    }
}

/// A USB device that could be a laser PiLight doesn't know.
#[derive(serde::Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub name: String,
    /// "04b4:1004"
    pub id: String,
}

/// Its USB numbers, as `Way::Usb` takes them.
pub fn id_of(vid: u16, pid: u16) -> String {
    format!("{vid:04x}:{pid:04x}")
}

/// What's plugged in, without what's plainly something else: sound, keyboards and mice, cameras, memory sticks, hubs,
/// Bluetooth.
pub fn devices() -> Vec<Device> {
    let other = |c: u8| matches!(c, 0x01 | 0x03 | 0x06 | 0x08 | 0x09 | 0x0b | 0x0e | 0xe0);
    let Ok(list) = nusb::list_devices() else { return vec![] };
    list.filter(|d| !other(d.class()) && !d.interfaces().any(|i| other(i.class())))
        .map(|d| {
            let id = id_of(d.vendor_id(), d.product_id());
            let name = [d.manufacturer_string(), d.product_string()].into_iter().flatten().map(str::trim).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
            Device { name: if name.is_empty() { id.clone() } else { name }, id }
        })
        .collect()
}

/// "missing", "restart" (installed, but Windows hasn't loaded it yet) or "ready". Other systems: "no".
pub fn state() -> &'static str {
    #[cfg(windows)]
    return if os::program().is_none() { "missing" } else if os::hubs().is_empty() { "restart" } else { "ready" };
    #[cfg(not(windows))]
    "no"
}

/// Start USBPcapCMD for the laser `which`: its USB numbers ("04b4:1004") or its PiLight controller ("bsl"…).
#[cfg(windows)]
pub fn start(which: &str) -> Result<(std::process::Child, String), String> {
    os::start(which)
}
#[cfg(not(windows))]
pub fn start(_: &str) -> Result<(std::process::Child, String), String> {
    Err("Recording a laser like this works on Windows only.".into())
}

/// A hub's device name as USBPcap gives it (`\??\USB#ROOT_HUB30#4&1159398&0&0#{…}`), as Windows' device id.
#[cfg_attr(not(windows), allow(dead_code))]
fn hub_id(link: &str) -> Option<String> {
    let s = link.trim_end_matches('\0').trim_start_matches(r"\??\").trim_start_matches(r"\\?\");
    let (id, _guid) = s.rsplit_once('#')?;
    Some(id.replace('#', r"\").to_ascii_uppercase())
}

#[cfg(windows)]
mod os {
    use std::path::PathBuf;
    use std::process::{Child, Command, Stdio};

    use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{CM_Get_Device_IDW, CM_Get_Parent, CM_Locate_DevNodeW, CR_SUCCESS};
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};
    use windows_sys::Win32::System::IO::DeviceIoControl;

    /// CTL_CODE(FILE_DEVICE_UNKNOWN, 0x803, METHOD_BUFFERED, FILE_ANY_ACCESS): which hub a filter sits on. Everyone may ask.
    const GET_HUB_SYMLINK: u32 = (0x22 << 16) | (0x803 << 2);

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    pub fn program() -> Option<PathBuf> {
        ["ProgramW6432", "ProgramFiles"].iter().filter_map(|v| std::env::var_os(v)).map(|d| PathBuf::from(d).join("USBPcap").join("USBPcapCMD.exe")).find(|p| p.is_file())
    }

    /// USBPcap's filters, each with the root hub it sits on.
    pub fn hubs() -> Vec<(String, String)> {
        (1..=32)
            .filter_map(|n| {
                let name = format!(r"\\.\USBPcap{n}");
                let w = wide(&name);
                // no access asked for: this only puts a question
                let h = unsafe { CreateFileW(w.as_ptr(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE, std::ptr::null(), OPEN_EXISTING, 0, std::ptr::null_mut()) };
                if h == INVALID_HANDLE_VALUE {
                    return None;
                }
                let (mut buf, mut got) = ([0u16; 1024], 0u32);
                let ok = unsafe {
                    let ok = DeviceIoControl(h, GET_HUB_SYMLINK, std::ptr::null(), 0, buf.as_mut_ptr().cast(), 2048, &mut got, std::ptr::null_mut());
                    CloseHandle(h);
                    ok
                };
                (ok != 0).then(|| super::hub_id(&String::from_utf16_lossy(&buf[..(got as usize / 2).min(buf.len())]))).flatten().map(|hub| (name, hub))
            })
            .collect()
    }

    /// The root hub a device hangs on, through any hubs between.
    fn root_of(instance: &str) -> Option<String> {
        let mut node = 0u32;
        if unsafe { CM_Locate_DevNodeW(&mut node, wide(instance).as_ptr(), 0) } != CR_SUCCESS {
            return None;
        }
        for _ in 0..12 {
            let (mut up, mut id) = (0u32, [0u16; 201]);
            if unsafe { CM_Get_Parent(&mut up, node, 0) } != CR_SUCCESS || unsafe { CM_Get_Device_IDW(up, id.as_mut_ptr(), id.len() as u32, 0) } != CR_SUCCESS {
                return None;
            }
            let id = String::from_utf16_lossy(&id).trim_end_matches('\0').to_ascii_uppercase();
            if id.starts_with(r"USB\ROOT_HUB") {
                return Some(id);
            }
            node = up;
        }
        None
    }

    pub fn start(which: &str) -> Result<(Child, String), String> {
        let exe = program().ok_or("USBPcap isn't installed on this computer.")?;
        let id = match which.contains(':') {
            true => which.to_string(),
            false => crate::usbscan::find_for(which).map(|u| super::id_of(u.vid, u.pid)).ok_or("Can't see the laser on USB. Check that it's on and plugged in.")?,
        };
        let d = nusb::list_devices()
            .map_err(|e| e.to_string())?
            .find(|d| super::id_of(d.vendor_id(), d.product_id()) == id)
            .ok_or("Can't see the laser on USB. Check that it's on and plugged in.")?;
        let hubs = hubs();
        if hubs.is_empty() {
            return Err("USBPcap isn't running yet. Restart the computer and try again.".into());
        }
        let root = root_of(&d.instance_id().to_string_lossy()).ok_or("Can't tell which USB port the laser is on. Plug it into another port and try again.")?;
        let (filter, _) = hubs.iter().find(|h| h.1 == root).ok_or("USBPcap doesn't cover the USB port the laser is on. Restart the computer, or plug the laser into another port, and try again.")?;
        let mut c = Command::new(exe);
        c.args(["-d", filter, "-o", "-", "-b", "16777216", "--devices", &d.device_address().to_string()]);
        // no console window
        std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000);
        let child = c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|e| format!("Couldn't start USBPcap: {e}"))?;
        Ok((child, format!("{id} {} {}", d.manufacturer_string().unwrap_or(""), d.product_string().unwrap_or("")).trim().to_string()))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub fn heading() -> Vec<u8> {
        let mut b = vec![0xd4, 0xc3, 0xb2, 0xa1, 2, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 0];
        b.extend(249u32.to_le_bytes());
        b
    }

    pub fn packet(irp: u64, done: bool, ep: u8, transfer: u8, status: u32, data: &[u8]) -> Vec<u8> {
        let head: u16 = if transfer == 2 { 28 } else { 27 };
        let mut p = head.to_le_bytes().to_vec();
        p.extend(irp.to_le_bytes());
        p.extend(status.to_le_bytes());
        p.extend([9, 0, done as u8, 1, 0, 5, 0, ep, transfer]);
        p.extend((data.len() as u32).to_le_bytes());
        if transfer == 2 {
            p.push(if done { 3 } else { 0 });
        }
        p.extend(data);
        let mut b = vec![0u8; 8];
        b.extend((p.len() as u32).to_le_bytes());
        b.extend((p.len() as u32).to_le_bytes());
        b.extend(p);
        b
    }

    #[test]
    fn a_recording_in_pieces_reads_the_same() {
        let all = [heading(), packet(1, false, 2, 3, 0, &[1, 2, 3]), packet(1, true, 2, 3, 0, &[]), packet(2, true, 0x84, 3, 0, b"ok")].concat();
        let whole = Reader::default().feed(&all).unwrap();
        assert_eq!(whole.len(), 3);
        let mut r = Reader::default();
        let bits: Vec<Packet> = all.chunks(7).flat_map(|c| r.feed(c).unwrap()).collect();
        assert_eq!(whole, bits);
        assert!(r.begun());
        assert!(Reader::default().feed(&[0; 24]).is_err());
    }

    /// The bytes USBPcap 1.5.4.0 wrote on Windows 11 for a virtual tablet: a device descriptor's question and answer.
    #[test]
    fn a_real_recording_is_read() {
        let real = [
            "d4c3b2a1020004000000000000000000ffff0000f900000056a5356ba198020024000000240000001c00000000000000",
            "0000000000000b00000100010080020800000000800600010000120056a5356ba19802002e0000002e0000001c000000",
            "000000000000000000000800010100010080021200000003120100020000004027060100000001030a01",
        ].concat();
        let bytes: Vec<u8> = (0..real.len() / 2).map(|i| u8::from_str_radix(&real[2 * i..2 * i + 2], 16).unwrap()).collect();
        let p = Reader::default().feed(&bytes).unwrap();
        assert_eq!((p.len(), p[0].done, p[0].transfer, p[0].data.len()), (2, false, 2, 8));
        assert_eq!((p[1].done, p[1].stage, p[1].data.len()), (true, 3, 18));
        // Windows' own questions aren't part of what the app says
        let mut t = Talk::default();
        assert!(p.into_iter().all(|p| t.said(p).is_none()));
    }

    #[test]
    fn whats_said_goes_the_right_way() {
        let mut t = Talk::default();
        let mut said = |irp, done, ep, transfer, status, data: &[u8]| {
            let mut r = Reader::default();
            r.feed(&heading()).unwrap();
            t.said(r.feed(&packet(irp, done, ep, transfer, status, data)).unwrap().remove(0))
        };
        assert_eq!(said(1, false, 0x02, 3, 0, &[9]), Some(Said::To(vec![9])));
        assert_eq!(said(1, true, 0x02, 3, 0, &[]), None);
        assert_eq!(said(2, false, 0x84, 3, 0, &[]), None);
        assert_eq!(said(2, true, 0x84, 3, 0, &[7, 7]), Some(Said::From(vec![7, 7])));
        // a vendor request and its answer
        assert_eq!(said(3, false, 0x80, 2, 0, &[0xc0, 0xb1, 0, 0, 0, 0, 2, 0]), Some(Said::To(vec![0xc0, 0xb1, 0, 0, 0, 0, 2, 0])));
        assert_eq!(said(3, true, 0x80, 2, 0, &[5, 6]), Some(Said::From(vec![5, 6])));
        assert_eq!(said(4, true, 0x84, 3, 0xC001_0000, &[]), None, "the app closing");
        assert!(matches!(said(5, true, 0x84, 3, 0xC000_0004, &[]), Some(Said::Trouble(s)) if s.contains("84")));
    }

    #[test]
    fn a_hubs_name_becomes_its_id() {
        assert_eq!(hub_id("\\??\\USB#ROOT_HUB30#4&1159398&0&0#{f18a0e88-c30c-11d0-8815-00a0c906bed8}\0").as_deref(), Some(r"USB\ROOT_HUB30\4&1159398&0&0"));
    }

    /// `cargo test -p laserlink usb_state -- --ignored --nocapture`: this computer's USBPcap and devices.
    #[test]
    #[ignore]
    fn usb_state() {
        println!("{} {:#?}", state(), devices());
        #[cfg(windows)]
        println!("{:#?}", os::hubs());
    }
}
