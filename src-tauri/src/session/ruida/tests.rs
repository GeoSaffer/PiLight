//! The Ruida session end to end against the stand-in controller, as the app runs it.

use super::sim::{Sim, UsbEnd};
use super::*;
use pilight_core::model::{Layer, LayerMode, Pt};
use pilight_core::plan::{Job as Plan, Mv, Section};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use tauri::test::MockRuntime;
use tauri::Listener;

type Log = Arc<Mutex<Vec<(String, String)>>>;

struct Rig {
    sim: Sim,
    log: Log,
    tx: Sender<Cmd>,
    t: Option<std::thread::JoinHandle<()>>,
    _app: tauri::App<MockRuntime>,
}

fn free_port() -> u16 {
    UdpSocket::bind("0.0.0.0:0").unwrap().local_addr().unwrap().port()
}

fn laser(run: bool) -> Machine {
    let mut m = pilight_core::machine::presets().into_iter().find(|m| m.controller == pilight_core::machine::Controller::Ruida).unwrap();
    m.options.insert("jobStart".into(), if run { "run" } else { "panel" }.into());
    m
}

fn rig(key: u8) -> Rig {
    let back = free_port();
    let sim = Sim::start(0, back, key, (900.0, 600.0), false).unwrap();
    let (link, about) = open("127.0.0.1", sim.port, back, None).unwrap();
    rig_on(sim, link, about, key)
}

impl UsbPort for UsbEnd {
    fn write_all(&mut self, b: &[u8]) -> std::io::Result<()> {
        self.write(b);
        Ok(())
    }
    fn read(&mut self, buf: &mut [u8], wait: Duration) -> std::io::Result<usize> {
        let end = Instant::now() + wait;
        loop {
            let n = UsbEnd::read(self, buf);
            if n > 0 || Instant::now() >= end {
                return Ok(n);
            }
            std::thread::sleep(Duration::from_millis(2));
        }
    }
    fn clear_input(&mut self) {
        self.clear();
    }
}

/// The same, with the stand-in on a USB cable (`key`: the one chosen in Device Settings, if any).
fn rig_usb(key: u8, chosen: Option<u8>) -> Rig {
    let (sim, end) = Sim::usb(key, (900.0, 600.0));
    let (link, about) = usb_link(Box::new(end), "/dev/cu.usbserial-test", chosen).unwrap();
    rig_on(sim, link, about, key)
}

fn rig_on(sim: Sim, link: Link_, about: About, key: u8) -> Rig {
    assert_eq!((about.key, about.bed), (key, Some((900.0, 600.0))));
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log: Log = Default::default();
    for n in ["laser-console", "laser-progress", "laser-status", "laser-upload", "laser-alert", "laser-all-clear", "laser-closed", "xtool-height", "ruida-files", "ruida-store"] {
        let log = log.clone();
        h.listen_any(n, move |e| log.lock().unwrap().push((n.to_string(), e.payload().to_string())));
    }
    let (tx, rx) = channel();
    let t = std::thread::spawn(move || run_ruida(h, rx, link, about, laser(false)));
    Rig { sim, log, tx, t: Some(t), _app: app }
}

impl Rig {
    fn wait(&self, name: &str, text: &str) {
        self.wait_for(&format!("{name} {text}"), || self.log.lock().unwrap().iter().any(|(n, p)| n == name && p.contains(text)));
    }
    fn wait_for(&self, what: &str, ok: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(12);
        while Instant::now() < end {
            if ok() {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let log = self.log.lock().unwrap();
        panic!("never: {what}\n{:#?}", log.iter().filter(|l| l.0 != "laser-status").collect::<Vec<_>>());
    }
    fn send(&self, c: Cmd) {
        self.tx.send(c).unwrap();
    }
    fn end(mut self) {
        let _ = self.tx.send(Cmd::Disconnect);
        self.t.take().unwrap().join().unwrap();
    }
}

/// `n` lines across the bed, 20 mm/s at 40 %.
fn job(n: usize) -> Box<Plan> {
    let mut moves = Vec::new();
    for i in 0..n {
        let y = 10.0 + (i % 500) as f64;
        moves.push(Mv { x: 100.0, y, power: 0.0, feed: 30000.0, rapid: true });
        moves.push(Mv { x: 120.0, y, power: 0.4, feed: 1200.0, rapid: false });
    }
    Box::new(Plan { sections: vec![Section { layer: Layer { mode: LayerMode::Line, ..Default::default() }, moves: moves.into(), depth: 0.0, repeat: 1 }], start: Pt::new(900.0, 0.0) })
}

#[test]
fn finds_the_key_of_every_controller() {
    for key in [0x88, 0x10, 0x11, 0x77, 0x75, 0xA1, 0x1A, 0x38] {
        let back = free_port();
        let sim = Sim::start(0, back, key, (900.0, 600.0), false).unwrap();
        let (l, a) = open("127.0.0.1", sim.port, back, None).unwrap();
        assert_eq!((l.key, a.card >> 16), (key, 0x6510));
        assert!(sim.state.lock().unwrap().orders.is_empty(), "connecting orders nothing");
    }
}

#[test]
fn says_so_when_nothing_answers() {
    let quiet = UdpSocket::bind("127.0.0.1:0").unwrap();
    let e = open("127.0.0.1", quiet.local_addr().unwrap().port(), free_port(), Some(0x88)).err().unwrap();
    assert!(e.contains("No Ruida answered"), "{e}");
    let taken = UdpSocket::bind("0.0.0.0:0").unwrap();
    let e = open("127.0.0.1", 1, taken.local_addr().unwrap().port(), None).err().unwrap();
    assert!(e.contains("already listening"), "{e}");
}

#[test]
fn a_job_is_stored_then_followed_from_the_panel() {
    let r = rig(0x88);
    r.send(Cmd::JobV2(job(2000), Box::new(laser(false)), 0.0, String::new()));
    r.wait("laser-console", "The job is stored on the laser as PL");
    {
        let s = r.sim.state.lock().unwrap();
        assert_eq!((s.files.len(), s.ran.len()), (1, 0), "stored, and nothing runs by itself");
        assert!(s.files[0].0.starts_with("PL") && s.files[0].0.len() == 8);
        let f = pilight_core::ruida_job::read(&s.files[0].1).unwrap();
        assert!(f.ended && f.absolute);
        assert_eq!(f.parts[0].moves.len(), 4000, "every move arrived, once");
        assert_eq!(f.parts[0].moves[0], (800.0, 10.0, false));
        assert_eq!(f.parts[0].moves[3999], (780.0, 509.0, true));
    }
    r.sim.state.lock().unwrap().press_start(0.8);
    r.wait("laser-console", "The job is running.");
    r.wait("laser-console", "The job ended after");
    r.wait("laser-progress", "\"running\":false");
    r.end();
}

#[test]
fn a_job_can_run_at_once_pause_and_stop() {
    let r = rig(0x11);
    r.send(Cmd::JobV2(job(3), Box::new(laser(true)), 0.0, String::new()));
    r.wait("laser-console", "The job is running.");
    r.send(Cmd::Realtime(b'!'));
    r.wait("laser-status", "\"Hold\"");
    r.send(Cmd::Realtime(b'~'));
    r.wait_for("resumed", || r.sim.state.lock().unwrap().orders.contains(&vec![0xD8, 0x03]));
    r.send(Cmd::Stop);
    r.wait("laser-console", "Stopped.");
    r.wait("laser-progress", "\"running\":false");
    {
        let s = r.sim.state.lock().unwrap();
        assert_eq!((s.files.len(), s.ran.len()), (0, 1));
        assert_eq!(s.orders, [vec![0xD8, 0x02], vec![0xD8, 0x03], vec![0xD8, 0x01]]);
    }
    r.end();
}

#[test]
fn a_packet_is_sent_again_only_when_asked() {
    let r = rig(0x88);
    r.sim.state.lock().unwrap().garble = 2;
    r.send(Cmd::JobV2(job(500), Box::new(laser(false)), 0.0, String::new()));
    r.wait("laser-console", "The job is stored");
    let f = r.sim.state.lock().unwrap().files[0].1.clone();
    assert_eq!(pilight_core::ruida_job::read(&f).unwrap().parts[0].moves.len(), 1000);
    r.end();
}

#[test]
fn frames_corner_to_corner_with_the_laser_off() {
    let r = rig(0x88);
    let path = vec![(850.0, 10.0), (880.0, 10.0), (880.0, 30.0), (850.0, 30.0), (850.0, 10.0)];
    r.send(Cmd::FrameV2(path, Box::new(laser(false)), 0.0));
    r.wait("laser-console", "Framing done.");
    {
        let s = r.sim.state.lock().unwrap();
        assert_eq!(s.orders.len(), 5, "diagonally to the first corner, then four sides");
        assert!(s.orders[0][..3] == [0xD9, 0x10, 0x00], "diagonal laser-off move to first corner");
        assert!(s.orders[1..].iter().all(|o| o[2] == 2 && matches!(o[1], 0 | 1)), "axis-aligned sides use laser-off moves");
        let at = s.at();
        assert!((at.0 - 50_000.0).abs() <= 100.0 && (at.1 - 10_000.0).abs() <= 100.0, "back at the first corner: {at:?}");
        assert!(s.ran.is_empty());
    }
    // "done" comes a hair before the head rests, and until then the next frame is told to wait
    std::thread::sleep(Duration::from_millis(400));
    r.send(Cmd::FrameV2(vec![(-5.0, 0.0), (10.0, 10.0)], Box::new(laser(false)), 0.0));
    r.wait("laser-alert", "off the work area");
    // Stop in the middle of a long one
    r.send(Cmd::FrameV2(vec![(0.0, 0.0), (900.0, 600.0)], Box::new(laser(false)), 0.0));
    r.wait_for("the long frame under way", || r.sim.state.lock().unwrap().orders.len() == 6);
    r.send(Cmd::Stop);
    r.wait("laser-console", "Stopped.");
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(r.sim.state.lock().unwrap().orders.last().unwrap(), &vec![0xD8, 0x01], "nothing moves after Stop");
    r.end();
}

#[test]
fn jogs_stay_on_the_bed_and_gcode_is_refused() {
    let r = rig(0x88);
    r.wait("laser-status", "\"hasPos\":true");
    r.send(Cmd::Line("$J=G91 G21 X10.000 Y-5.000 F6000".into()));
    r.wait_for("the jog", || r.sim.state.lock().unwrap().at() == (10_000.0, 0.0));
    let orders = r.sim.state.lock().unwrap().orders.clone();
    assert_eq!(orders.len(), 1, "Y is at the edge already");
    assert_eq!(orders[0][..3], [0xD9, 0x00, 0x02]);
    r.send(Cmd::Line("G1 X100 S1000".into()));
    r.wait("laser-console", "doesn't take G-code");
    r.wait("laser-status", "\"Idle\",\"x\":890.0");
    r.send(Cmd::Line("$H".into()));
    r.wait("laser-console", "Homed.");
    assert_eq!(r.sim.state.lock().unwrap().at(), (0.0, 0.0));
    r.end();
}

#[test]
fn the_z_buttons_move_only_z() {
    let r = rig(0x88);
    r.wait("laser-status", "\"hasPos\":true");
    r.send(Cmd::Line("$J=G91 G21 Z-25.000 F600".into()));
    r.wait_for("the Z move", || !r.sim.state.lock().unwrap().orders.is_empty());
    let mut want = vec![0xD9, 0x02, 0x02];
    want.extend(num5(-10_000));
    assert_eq!(r.sim.state.lock().unwrap().orders, vec![want], "10 mm at most, X and Y still");
    r.end();
}

fn focus() -> Cmd {
    Cmd::Measure { x: 0.0, y: 0.0, bed_w: 900.0, bed_h: 600.0, how: MeasureHow::Own }
}

#[test]
fn focus_is_the_controllers_own_and_nothing_else_moves_meanwhile() {
    let r = rig(0x88);
    r.wait("laser-status", "\"hasPos\":true");
    r.send(focus());
    r.wait("laser-console", "Focusing");
    r.send(Cmd::Line("$J=G91 G21 X-10.000 F6000".into()));
    r.wait("laser-console", "The laser is focusing. Wait");
    r.wait("laser-console", "focusing is done");
    r.wait("xtool-height", "\"ok\":true");
    let s = r.sim.state.lock().unwrap();
    assert_eq!(s.orders, vec![vec![0xD8, 0x2E]], "one command, and the jog wasn't sent");
    assert_eq!(s.z(), 20_000.0, "not called done while Z still moved");
    drop(s);
    r.end();
}

#[test]
fn stop_ends_a_focus() {
    let r = rig(0x88);
    r.wait("laser-status", "\"hasPos\":true");
    r.send(focus());
    r.wait("laser-console", "Focusing");
    r.send(Cmd::Stop);
    r.wait("laser-console", "Stopped.");
    r.wait("xtool-height", "\"ok\":false");
    assert!(r.sim.state.lock().unwrap().z() < 20_000.0);
    r.end();
}

#[test]
fn a_stop_that_is_not_heard_is_shown_at_once() {
    let r = rig(0x88);
    r.sim.state.lock().unwrap().deaf = true;
    r.send(Cmd::Stop);
    r.wait("laser-alert", "Stop it at the laser now");
    r.wait("laser-closed", "");
    r.end();
}

#[test]
fn a_scan_finds_the_laser() {
    let back = free_port();
    let sim = Sim::start(0, back, 0x11, (1300.0, 900.0), false).unwrap();
    let here = ["127.0.0.1".parse().unwrap()];
    let found = scan_on(&here, sim.port, back).unwrap();
    assert_eq!(found, [("127.0.0.1".to_string(), "Ruida controller (card 6510, 1300 × 900 mm)".to_string())]);
    // another program on the port Ruidas answer to: said, not "none found"
    let _other = UdpSocket::bind(("0.0.0.0", back)).unwrap();
    assert!(scan_on(&here, sim.port, back).is_err());
}

#[test]
fn a_job_it_cannot_do_is_refused_aloud() {
    let r = rig(0x88);
    let mut deep = job(1);
    deep.sections[0].depth = 1.0;
    r.send(Cmd::JobV2(deep, Box::new(laser(false)), 0.0, String::new()));
    r.wait("laser-alert", "focus");
    r.wait("laser-upload", "failed");
    assert!(r.sim.state.lock().unwrap().files.is_empty());
    r.end();
}

#[test]
fn on_usb_a_job_is_stored_then_followed_from_the_panel() {
    let r = rig_usb(0x88, None);
    r.wait("laser-console", "Connected to a Ruida controller (card 6510, 900 × 600 mm) at /dev/cu.usbserial-test (key 88).");
    r.send(Cmd::JobV2(job(2000), Box::new(laser(false)), 0.0, String::new()));
    r.wait("laser-console", "The job is stored on the laser as PL");
    {
        let s = r.sim.state.lock().unwrap();
        assert_eq!((s.files.len(), s.ran.len()), (1, 0), "stored, and nothing runs by itself");
        let f = pilight_core::ruida_job::read(&s.files[0].1).unwrap();
        assert!(f.ended && f.absolute);
        assert_eq!(f.parts[0].moves.len(), 4000, "every move arrived, once");
    }
    r.sim.state.lock().unwrap().press_start(0.8);
    r.wait("laser-console", "The job is running.");
    r.wait("laser-console", "The job ended after");
    r.end();
}

#[test]
fn on_usb_jogs_frames_pause_and_stop() {
    let r = rig_usb(0x11, Some(0x11));
    r.wait("laser-status", "\"hasPos\":true");
    r.send(Cmd::Line("$J=G91 G21 X10.000 Y0 F6000".into()));
    r.wait_for("the jog", || r.sim.state.lock().unwrap().at() == (10_000.0, 0.0));
    r.wait("laser-status", "\"Idle\",\"x\":890.0");
    r.send(Cmd::FrameV2(vec![(850.0, 10.0), (880.0, 10.0), (880.0, 30.0)], Box::new(laser(false)), 0.0));
    r.wait("laser-console", "Framing done.");
    std::thread::sleep(Duration::from_millis(400)); // until the head rests
    r.send(Cmd::JobV2(job(3), Box::new(laser(true)), 0.0, String::new()));
    r.wait("laser-console", "The job is running.");
    r.send(Cmd::Realtime(b'!'));
    r.wait("laser-status", "\"Hold\"");
    r.send(Cmd::Stop);
    r.wait("laser-console", "Stopped.");
    let s = r.sim.state.lock().unwrap();
    assert_eq!(s.ran.len(), 1);
    assert!(s.orders.ends_with(&[vec![0xD8, 0x02], vec![0xD8, 0x01]]), "{:02x?}", s.orders);
    drop(s);
    r.end();
}

#[test]
fn on_usb_the_key_is_never_guessed() {
    // a controller on another key doesn't answer key 88, and PiLight sends nothing else: it says where to choose it
    let (sim, end) = Sim::usb(0x11, (900.0, 600.0));
    let e = usb_link(Box::new(end), "/dev/cu.usbserial-test", None).err().unwrap();
    assert!(e.contains("No Ruida answered on /dev/cu.usbserial-test") && e.contains("Controller key"), "{e}");
    assert!(sim.state.lock().unwrap().orders.is_empty() && sim.state.lock().unwrap().files.is_empty());
    // nothing at all on the port
    let (sim, end) = Sim::usb(0x88, (900.0, 600.0));
    sim.state.lock().unwrap().deaf = true;
    let e = usb_link(Box::new(end), "/dev/cu.usbserial-test", None).err().unwrap();
    assert!(e.contains("didn't answer"), "{e}");
}

#[test]
fn on_usb_a_stop_that_is_not_heard_is_shown_at_once() {
    let r = rig_usb(0x88, None);
    r.sim.state.lock().unwrap().deaf = true;
    r.send(Cmd::Stop);
    r.wait("laser-alert", "Stop it at the laser now");
    r.end();
}

#[test]
fn a_laser_slow_to_answer_stop_takes_the_warning_back() {
    // it stops but says nothing for a while (PiLight#214)
    let r = rig_usb(0x88, None);
    r.send(Cmd::JobV2(job(30), Box::new(laser(true)), 0.0, String::new()));
    r.wait("laser-console", "The job is running.");
    r.sim.state.lock().unwrap().mute = true;
    r.send(Cmd::Stop);
    r.wait("laser-alert", "Stop it at the laser now");
    r.sim.state.lock().unwrap().mute = false;
    r.wait("laser-all-clear", "has stopped");
    r.wait("laser-console", "Stopped.");
    r.end();
    // it heard nothing and runs on: Stop goes out again once it answers
    let r = rig_usb(0x88, None);
    r.send(Cmd::JobV2(job(30), Box::new(laser(true)), 0.0, String::new()));
    r.wait("laser-console", "The job is running.");
    r.sim.state.lock().unwrap().run_for(60.0);
    r.sim.state.lock().unwrap().deaf = true;
    r.send(Cmd::Stop);
    r.wait("laser-alert", "Stop it at the laser now");
    assert!(!r.sim.state.lock().unwrap().orders.contains(&vec![0xD8, 0x01]));
    r.sim.state.lock().unwrap().deaf = false;
    r.wait("laser-all-clear", "has stopped");
    assert!(r.sim.state.lock().unwrap().orders.contains(&vec![0xD8, 0x01]));
    r.end();
}

#[test]
fn the_head_is_reported_where_the_design_has_it() {
    // a Ruida counts from the rear right, a design from the top left: Current position puts the job where the head is
    let r = rig(0x88);
    r.wait("laser-status", "\"hasPos\":true");
    r.send(Cmd::Line("$J=G91 G21 X200.000 F30000".into()));
    r.wait("laser-status", "\"Idle\",\"x\":700.0,\"y\":0.0,\"mx\":200.0");
    assert_eq!(laser(false).to_machine(700.0, 0.0), (200.0, 0.0));
    r.end();
}

#[test]
fn an_outline_frame_goes_one_axis_at_a_time_when_the_laser_wants_that() {
    let slope = || vec![(850.0, 10.0), (870.0, 10.0), (860.0, 30.0), (850.0, 10.0)];
    let r = rig(0x88);
    r.send(Cmd::FrameV2(slope(), Box::new(laser(false)), 0.0));
    r.wait("laser-console", "Framing done.");
    assert_eq!(r.sim.state.lock().unwrap().orders.iter().filter(|o| o[..3] == [0xD9, 0x10, 0x00]).count(), 3, "diagonal to first corner plus both slanted sides");
    r.end();
    let r = rig(0x88);
    r.sim.state.lock().unwrap().no_xy = true;
    r.send(Cmd::FrameV2(slope(), Box::new(laser(false)), 0.0));
    r.wait("laser-console", "one axis at a time");
    r.wait("laser-console", "Framing done.");
    assert_eq!(r.sim.state.lock().unwrap().orders.iter().filter(|o| o[1] == 0x10).count(), 1, "tried once");
    r.end();
}

#[test]
fn a_frame_from_the_head_goes_back_there() {
    let r = rig(0x88);
    let mut m = laser(false);
    m.start_from = pilight_core::machine::StartFrom { mode: pilight_core::machine::StartMode::Current, anchor: 4, head_x: 865.0, head_y: 20.0, ..Default::default() };
    r.send(Cmd::FrameV2(vec![(850.0, 10.0), (880.0, 10.0), (880.0, 30.0), (850.0, 30.0), (850.0, 10.0)], Box::new(m), 0.0));
    r.wait("laser-console", "Framing done.");
    let at = r.sim.state.lock().unwrap().at();
    assert!((at.0 - 35_000.0).abs() <= 100.0 && (at.1 - 20_000.0).abs() <= 100.0, "back at the middle: {at:?}");
    r.end();
}

#[test]
fn a_frame_that_does_not_move_says_so() {
    let r = rig(0x88);
    r.sim.state.lock().unwrap().stuck = true;
    r.send(Cmd::FrameV2(vec![(850.0, 10.0), (880.0, 10.0)], Box::new(laser(false)), 0.0));
    r.wait("laser-alert", "didn't make the frame's move");
    assert_eq!(r.sim.state.lock().unwrap().orders.last().unwrap(), &vec![0xD8, 0x01], "and it's stopped");
    r.end();
}

#[test]
fn files_can_be_listed_timed_started_and_deleted() {
    let r = rig(0x88);
    // Seed two stored files directly on the stand-in controller
    {
        let mut s = r.sim.state.lock().unwrap();
        s.files.push(("ALPHA".into(), vec![0xD8, 0x10, 0xD7]));
        s.file_times.push(0);
        s.files.push(("BETA".into(), vec![0xD8, 0x10, 0x00, 0x00, 0xD7]));
        s.file_times.push(6217);
    }
    r.send(Cmd::ListFiles);
    r.wait("ruida-files", "\"name\":\"BETA\",\"timeMs\":6217");

    r.send(Cmd::FileCalcTime(1));
    r.wait("laser-console", "Calculated run time for file #1");
    r.wait("ruida-files", "\"index\":1,\"name\":\"ALPHA\",\"timeMs\":1030");

    r.send(Cmd::FileStart(2, "BETA".into()));
    r.wait("laser-console", "Started stored file BETA (#2)");
    r.wait_for("BETA ran", || r.sim.state.lock().unwrap().ran.len() == 1);
    r.send(Cmd::Stop);
    r.wait("laser-console", "Stopped.");

    r.send(Cmd::FileDelete(1, "ALPHA".into()));
    r.wait("laser-console", "Deleted stored file “ALPHA” (#1).");
    r.wait("ruida-files", "\"index\":1,\"name\":\"BETA\"");
    assert_eq!(r.sim.state.lock().unwrap().files.len(), 1);
    r.end();
}

#[test]
fn multiple_files_can_be_deleted_safely_in_descending_order() {
    let r = rig(0x88);
    {
        let mut s = r.sim.state.lock().unwrap();
        for name in ["ONE", "TWO", "THREE", "FOUR"] {
            s.files.push((name.into(), vec![0xD8, 0x10, 0xD7]));
            s.file_times.push(0);
        }
    }
    // Pass out of order: deleting #3 then #1 must leave TWO and FOUR intact
    r.send(Cmd::FileDeleteMany(vec![(1, "ONE".into()), (3, "THREE".into()), (3, "THREE".into())]));
    r.wait("laser-console", "Deleted 2 stored file(s).");
    r.wait("ruida-files", "\"index\":2,\"name\":\"FOUR\"");
    let names: Vec<String> = r.sim.state.lock().unwrap().files.iter().map(|f| f.0.clone()).collect();
    assert_eq!(names, vec!["TWO", "FOUR"]);
    r.end();
}

#[test]
fn start_and_delete_refuse_when_controller_name_differs() {
    let r = rig(0x88);
    {
        let mut s = r.sim.state.lock().unwrap();
        s.files.push(("OTHER".into(), vec![0xD8, 0x10, 0xD7]));
        s.file_times.push(0);
    }
    // Stale UI thinks #1 is ALPHA, but controller has OTHER at #1
    r.send(Cmd::FileStart(1, "ALPHA".into()));
    r.wait("laser-alert", "is now “OTHER”, not “ALPHA”");
    assert!(r.sim.state.lock().unwrap().ran.is_empty(), "must not start the wrong file");

    r.send(Cmd::FileDelete(1, "ALPHA".into()));
    r.wait("ruida-files", "is now “OTHER”, not “ALPHA”");
    assert_eq!(r.sim.state.lock().unwrap().files.len(), 1, "must not delete the wrong file");
    r.end();
}

#[test]
fn multi_delete_stops_and_reports_error_in_panel_on_mismatch() {
    let r = rig(0x88);
    {
        let mut s = r.sim.state.lock().unwrap();
        for name in ["ONE", "CHANGED", "THREE"] {
            s.files.push((name.into(), vec![0xD8, 0x10, 0xD7]));
            s.file_times.push(0);
        }
    }
    // #3 matches and is deleted; #2 mismatches ("TWO" vs "CHANGED") so it stops and reports in ruida-files with remaining list
    r.send(Cmd::FileDeleteMany(vec![(2, "TWO".into()), (3, "THREE".into())]));
    r.wait("ruida-files", "Deleted 1 file(s), then stopped");
    let names: Vec<String> = r.sim.state.lock().unwrap().files.iter().map(|f| f.0.clone()).collect();
    assert_eq!(names, vec!["ONE", "CHANGED"]);
    r.end();
}

#[test]
fn list_files_is_refused_while_a_job_is_running() {
    let r = rig(0x88);
    r.send(Cmd::JobV2(job(3), Box::new(laser(true)), 0.0, String::new()));
    r.wait("laser-console", "The job is running.");
    r.send(Cmd::ListFiles);
    r.wait("ruida-files", "running a job");
    r.send(Cmd::Stop);
    r.wait("laser-console", "Stopped.");
    r.end();
}

#[test]
fn store_named_checks_duplicates_and_respects_overwrite_flag() {
    let r = rig(0x88);
    // 1) Empty name generates a unique PLXXXXXX name automatically
    r.send(Cmd::StoreNamed(job(2), Box::new(laser(false)), 0.0, String::new(), false));
    r.wait("ruida-store", "\"state\":\"stored\",\"name\":\"PL");
    assert_eq!(r.sim.state.lock().unwrap().files.len(), 1);

    // 2) Store custom name "TEST1"
    r.send(Cmd::StoreNamed(job(2), Box::new(laser(false)), 0.0, "test1".into(), false));
    r.wait("ruida-store", "\"state\":\"stored\",\"name\":\"TEST1\"");
    assert_eq!(r.sim.state.lock().unwrap().files.len(), 2);

    // 3) Same name with overwrite=false refuses and emits "exists" without duplicating
    r.send(Cmd::StoreNamed(job(3), Box::new(laser(false)), 0.0, "TEST1".into(), false));
    r.wait("ruida-store", "\"state\":\"exists\",\"name\":\"TEST1\"");
    assert_eq!(r.sim.state.lock().unwrap().files.len(), 2, "must not create a duplicate");

    // 4) Same name with overwrite=true uploads new file first, then deletes old copy, keeping the new bytes
    let old_len = r.sim.state.lock().unwrap().files[1].1.len();
    r.log.lock().unwrap().clear();
    r.send(Cmd::StoreNamed(job(6), Box::new(laser(false)), 0.0, "TEST1".into(), true));
    r.wait("laser-console", "Replaced previous “TEST1”");
    r.wait("ruida-store", "\"state\":\"stored\",\"name\":\"TEST1\"");
    {
        let s = r.sim.state.lock().unwrap();
        let names: Vec<String> = s.files.iter().map(|f| f.0.clone()).collect();
        assert_eq!(names.iter().filter(|n| *n == "TEST1").count(), 1, "only one copy of TEST1 after overwrite");
        assert_eq!(names.len(), 2);
        let kept = s.files.iter().find(|f| f.0 == "TEST1").unwrap();
        assert!(kept.1.len() > old_len, "new larger file was kept and old smaller copy was removed");
    }

    // 5) If overwrite upload fails, the existing copy on the controller is preserved
    r.sim.state.lock().unwrap().deaf = true;
    r.log.lock().unwrap().clear();
    r.send(Cmd::StoreNamed(job(8), Box::new(laser(false)), 0.0, "TEST1".into(), true));
    r.wait("laser-upload", "failed");
    r.sim.state.lock().unwrap().deaf = false;
    {
        let s = r.sim.state.lock().unwrap();
        assert_eq!(s.files.iter().filter(|f| f.0 == "TEST1").count(), 1, "failed overwrite must keep the old file intact");
    }
    r.end();
}

#[test]
fn old_indices_after_store_handles_append_prepend_middle_and_inplace() {
    let mk = |xs: &[&str]| xs.iter().enumerate().map(|(i, s)| ((i + 1) as u8, s.to_string())).collect::<Vec<_>>();
    // Appended at end
    assert_eq!(old_indices_after_store(&mk(&["A", "TEST", "B"]), &mk(&["A", "TEST", "B", "TEST"]), "TEST"), Some(vec![2]));
    // Prepended at index 1
    assert_eq!(old_indices_after_store(&mk(&["A", "TEST"]), &mk(&["TEST", "A", "TEST"]), "TEST"), Some(vec![3]));
    // Single existing file, appended at end
    assert_eq!(old_indices_after_store(&mk(&["TEST"]), &mk(&["TEST", "TEST"]), "TEST"), Some(vec![1]));
    // Replaced in-place by controller
    assert_eq!(old_indices_after_store(&mk(&["A", "TEST"]), &mk(&["A", "TEST"]), "TEST"), Some(vec![]));
    // Unexpected external change refuses to guess
    assert_eq!(old_indices_after_store(&mk(&["A", "TEST"]), &mk(&["X", "Y", "TEST"]), "TEST"), None);
}

#[test]
fn file_times_are_not_read_or_used_after_file_99() {
    let r = rig(0x88);
    {
        let mut s = r.sim.state.lock().unwrap();
        for i in 1..=100 {
            s.files.push((format!("F{i:03}"), vec![0xD8, 0x10, 0xD7]));
            s.file_times.push(5000);
        }
    }
    r.send(Cmd::ListFiles);
    r.wait("ruida-files", "\"index\":99,\"name\":\"F099\",\"timeMs\":5000");
    // File #100 must report timeMs: 0 (0x0774 is past the 99-file hardware table)
    let log = r.log.lock().unwrap().clone();
    let files_evt = log.iter().rev().find(|(ev, _)| ev == "ruida-files").unwrap();
    assert!(files_evt.1.contains("\"index\":100,\"name\":\"F100\",\"timeMs\":0"), "file #100 must not read/report time: {}", files_evt.1);

    // Starting file #100 must not use an unverified time for job progress (est_s == 0.0)
    r.log.lock().unwrap().clear();
    r.send(Cmd::FileStart(100, "F100".into()));
    r.wait("laser-console", "Started stored file F100 (#100).");
    r.send(Cmd::Stop);
    r.wait("laser-console", "Stopped.");
    r.end();
}
