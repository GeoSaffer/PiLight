//! GRBL lasers (USB, network, the virtual laser): streaming G-code with flow control, status, alarms.

use super::*;
use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};

/// The GRBL plug-in's connect side (docs/PLUGINS.md §4.2): USB (serial) or the network, streamed with GRBL's flow
/// control.
pub struct GrblConnect;
pub static GRBL_CONNECT: GrblConnect = GrblConnect;

impl crate::connect::Connect for GrblConnect {
    fn id(&self) -> &'static str {
        "grbl"
    }
    fn opens(&self, kind: &str, _m: &Machine) -> Result<bool, String> {
        Ok(matches!(kind, "serial" | "tcp"))
    }
    fn open(&self, cx: &crate::connect::Cx, kind: &str, address: &str, machine: Machine) -> Result<(), String> {
        crate::connect::stream(cx, kind, address, machine, Flow::grbl())
    }
}

pub fn run_grbl<R: Runtime>(app: AppHandle<R>, link: Box<dyn Link>, machine: Machine, rx: Receiver<Cmd>, flow: Flow) {
    crate::session::emit(&app, "laser-console", ConsoleMsg { dir: "info", text: format!("Connected via {}", link.describe()) });
    let mut s = Grbl {
        link,
        machine,
        flow,
        manual: VecDeque::new(),
        job: Vec::new(),
        job_idx: 0,
        inflight: VecDeque::new(),
        prog: Progress::default(),
        job_started: Instant::now(),
        linebuf: Vec::new(),
        last_poll: Instant::now(),
        last_prog: Instant::now(),
        unlock_after_reset: false,
        unlocking: None,
        idle_seen_after_job: 0,
        end_said: false,
        idle_since: None,
        told_unanswered: false,
        welcomed: false,
        helps_asked: 0,
        stray_help: false,
        stray_ok: false,
        opened: Instant::now(),
        answered: false,
        nudged: false,
        heard: false,
        silent_after: TELL_SILENT,
        overrides: None,
        last_jog: None,
        beam_checked: false,
        off_to_home: false,
        lost: false,
        state: String::new(),
        work_zero: [0.0; 2],
        homing: None,
        pull_off: None,
        asked: Asked::No,
        cluster: 0,
        room: 0,
    };
    // its job was cut off when the connection was lost: the beam may be on this moment, and half a line waiting
    if CUT_OFF.lock().is_ok_and(|mut c| c.remove(&s.machine.id)) {
        s.reset_beam(&Host { app: &app, rx: &rx });
    }
    super::run(&app, &rx, &mut s);
}

struct Grbl {
    link: Box<dyn Link>,
    machine: Machine,
    flow: Flow,
    manual: VecDeque<String>,
    job: Vec<String>,
    job_idx: usize,
    /// bytes, the job line it is (its place in `job`; none: typed or a jog), when sent
    inflight: VecDeque<(usize, Option<usize>, Instant)>,
    prog: Progress,
    job_started: Instant,
    linebuf: Vec<u8>,
    last_poll: Instant,
    last_prog: Instant,
    unlock_after_reset: bool,
    /// the unlock after PiLight's own reset: when it was last sent, and how often (none: the laser isn't locked any more)
    unlocking: Option<(Instant, u32)>,
    idle_seen_after_job: u32,
    /// the laser has said the job is over (`Flow::ends_on`) since its last line was answered
    end_said: bool,
    /// the laser has reported Idle, with nothing else said, since then
    idle_since: Option<Instant>,
    /// this job's unanswered lines have been reported
    told_unanswered: bool,
    /// its welcome line has come (GRBL sends one when it starts, often because PiLight connected)
    welcomed: bool,
    /// `$` lines PiLight sent (the Console), whose help text hasn't come yet
    helps_asked: usize,
    /// something else on the laser's serial line asks GRBL for its help text: a NEJE Master 2S Max's board, every five
    /// seconds (PiLight#136, 2026-12-22)
    stray_help: bool,
    /// the next `ok` answers that, not a line of PiLight's
    stray_ok: bool,
    /// when the connection opened
    opened: Instant,
    /// it has sent a status report: it knows GRBL's one-byte commands
    answered: bool,
    /// it was sent an empty line, to hear what it is
    nudged: bool,
    /// a line of plain text has come from it (at the wrong baud rate there's nothing, or gibberish)
    heard: bool,
    /// nothing heard this long after connecting: the user is told
    silent_after: Duration,
    /// speed and power in % of the job's own, as it last said (GRBL adds them to a report now and then)
    overrides: Option<[u32; 2]>,
    /// the last jog and when it was sent: a held arrow sends the same one many times a second
    last_jog: Option<(String, Instant)>,
    /// the beam an earlier connection may have left on has been seen to
    beam_checked: bool,
    /// the beam was turned off for the homing that comes next
    off_to_home: bool,
    /// the connection was lost, not ended
    lost: bool,
    /// GRBL's state as last reported
    state: String,
    /// how far its work zero (G54, G92) is from machine zero; GRBL adds it to a report now and then
    work_zero: [f64; 2],
    /// while it reports Home: since when the head has stood where it is, and what was said about that
    homing: Option<Homing>,
    /// its `$27`, once seen: how far it backs off its switches after homing, mm
    pull_off: Option<f64>,
    /// `$I`, asked once when it's first idle: what it can do
    asked: Asked,
    /// how many pixels it takes in a line (0: one)
    cluster: usize,
    /// its receive buffer, as it said, bytes (0: it didn't)
    room: usize,
}

struct Homing {
    at: (f64, f64),
    still_since: Instant,
    told_still: bool,
    told_moves: bool,
}

#[derive(PartialEq)]
enum Asked {
    No,
    Waiting,
    Done,
}

/// No more than this ahead of the laser, whatever buffer it says it has, bytes
const MOST_AHEAD: usize = 1023;

/// Lasers (`Machine::id`) whose connection was lost during a job. GRBL carries on with the lines it has, and then stands
/// still with the beam as the last one left it, even while homing: Windows went to sleep during a job, and after
/// reconnecting the laser burned all the way home (PiLight#230, 2026-12-27).
static CUT_OFF: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// Turns the beam off, and leaves no power for a later M3 or M4 to come on with.
const BEAM_OFF: &str = "M5 S0";

/// The same jog again within this time is a held arrow: the Console shows it once.
const SAME_JOG: Duration = Duration::from_millis(400);

/// GRBL's one-byte commands for speed and power back to 100%.
const PLAIN_SPEED_AND_POWER: [u8; 2] = [0x90, 0x99];

/// No status report this long after connecting: an empty line shows what it is. GRBL just says `ok`; Marlin only reads whole
/// lines, so it answers all the `?` it was sent with "Unknown command".
const SILENT: Duration = Duration::from_secs(4);

/// Nothing readable from the laser this long after connecting: PiLight says so. The port opens whatever is on it, so "Connected"
/// is all a user saw of a laser set to another baud rate (a Flux Beambox, PiLight#197, 2026-12-25). Longer than a board takes
/// to start when the port opens.
const TELL_SILENT: Duration = Duration::from_secs(8);
/// A homing laser may say nothing until it's done.
const HOMING: Duration = Duration::from_secs(90);

/// Homing, and the head not moving for this long: it's stuck.
const HOMING_STUCK: Duration = Duration::from_secs(20);

/// Still locked this long after the unlock that follows Stop: the laser wasn't listening yet, so it's sent again. An Ortur
/// Aufero 2 S2 says it's ready a moment too early and drops it, and then refused the next job (2026-12-23).
const UNLOCK_AGAIN: Duration = Duration::from_millis(500);
const UNLOCK_TRIES: u32 = 4;

/// Room kept free in GRBL's buffer for the lines something else sends it (`$` and its line end).
const STRAY_ROOM: usize = 4;

/// Idle this long with lines unanswered: their answers aren't coming (a line lost on the way, a reset PiLight didn't
/// see). Longer than any pause (G4) jobs have, which GRBL also reports as Idle.
const UNANSWERED: Duration = Duration::from_secs(20);

impl Grbl {
    /// Beam off at once, and nothing left of an earlier job: GRBL's reset, then unlocked as after Stop.
    fn reset_beam<R: Runtime>(&mut self, h: &Host<R>) {
        let _ = self.link.write_all(&[0x18]);
        self.inflight.clear();
        self.helps_asked = 0;
        self.unlock_after_reset = true;
        self.unlocking = None;
        h.console("info", "Reset the laser: an earlier job may have left the beam on.".into());
    }

    fn start<R: Runtime>(&mut self, h: &Host<R>, lines: Vec<String>, framing: bool) {
        // never in place of a running one: the rest of it would be lost, with its buffered lines still burning
        if self.prog.running {
            h.console("error", "The laser is still busy; stop it or wait for it to finish.".into());
            return;
        }
        // what was changed during the last job isn't for this one
        if self.overrides.is_some_and(|o| o != [100, 100]) {
            let _ = self.link.write_all(&PLAIN_SPEED_AND_POWER);
        }
        self.beam_checked = true; // a job sets the beam itself
        self.job = lines.into_iter().map(|l| strip(&l)).filter(|l| !l.is_empty()).collect();
        if self.cluster > 1 && self.machine.clusters {
            let plain = self.job.len();
            self.job = pilight_core::cluster::cluster(std::mem::take(&mut self.job), self.cluster);
            if self.job.len() < plain {
                h.console("info", format!("Sending up to {} pixels in a line: {} lines instead of {plain}.", self.cluster, self.job.len()));
            }
        }
        self.job_idx = 0;
        self.prog = Progress { running: true, total: self.job.len(), ..Default::default() };
        self.job_started = Instant::now();
        self.idle_seen_after_job = 0;
        self.end_said = false;
        self.told_unanswered = false;
        h.console("info", format!("{}: {} lines", if framing { "Framing" } else { "Job started" }, self.job.len()));
    }
}

impl<R: Runtime> Session<R> for Grbl {
    fn place(&mut self, m: &Machine) {
        super::take_place(&mut self.machine, m);
    }
    fn line(&mut self, h: &Host<R>, line: String) {
        // a move asked for while it homes would come later, all at once, from wherever that ends (PiLight#238)
        if let Some(home) = self.homing.as_mut().filter(|_| line.starts_with("$J=")) {
            if !std::mem::replace(&mut home.told_moves, true) {
                h.console("info", "The laser is homing: wait until that's done to move the head.".into());
            }
            return;
        }
        self.manual.push_back(line);
    }

    fn realtime(&mut self, _h: &Host<R>, byte: u8) {
        let _ = self.link.write_all(&[byte]);
    }

    fn job(&mut self, h: &Host<R>, lines: Vec<String>) {
        self.start(h, lines, false);
    }

    /// GRBL traces a frame as a job
    fn frame(&mut self, h: &Host<R>, lines: Vec<String>) {
        self.start(h, lines, true);
    }

    fn stop(&mut self, h: &Host<R>) {
        let _ = self.link.write_all(&[0x18]);
        self.job.clear();
        self.job_idx = 0;
        self.manual.clear();
        self.off_to_home = false;
        self.inflight.clear();
        self.helps_asked = 0;
        if self.prog.running {
            self.prog.running = false;
            crate::session::emit(&h.app, "laser-progress", self.prog.clone());
        }
        self.unlock_after_reset = true;
        self.unlocking = None;
        h.console("info", "Stopped (soft reset).".into());
    }

    /// A job or frame still running is stopped: GRBL would finish the lines it has, and with constant power (M3) the
    /// beam would then stay on with the head still.
    fn close(&mut self, h: &Host<R>) {
        if self.prog.running {
            let _ = self.link.write_all(&[0x18]);
            if !self.lost {
                h.console("info", "Stopped the laser (soft reset).".into());
            }
            // let the byte leave before the port closes
            std::thread::sleep(Duration::from_millis(100));
            if self.lost {
                if let (false, Ok(mut c)) = (self.machine.id.is_empty(), CUT_OFF.lock()) {
                    c.insert(self.machine.id.clone());
                }
                h.alert("The connection to the laser was lost during the job. The beam may still be on: look at the laser now, and switch it off there if it is.".into());
            }
        }
    }

    fn poll(&mut self, h: &Host<R>) -> Next {
        let app = h.app;
        let mut flow = self.flow;
        // lines with many pixels are long: GRBL's own 128 bytes hold hardly two
        if self.cluster > 1 && self.machine.clusters && flow.rx_limit > 0 {
            flow.rx_limit = flow.rx_limit.max(self.room.saturating_sub(1).min(MOST_AHEAD));
        }
        if self.asked == Asked::No && self.state == "Idle" && self.beam_checked && self.manual.is_empty() && self.inflight.is_empty() && !self.prog.running {
            self.asked = Asked::Waiting;
            self.manual.push_back("$I".into());
        }
        if self.stray_help {
            flow.rx_limit = flow.rx_limit.saturating_sub(STRAY_ROOM);
        }
        // ---- send (character-counting flow control)
        let used = |q: &VecDeque<(usize, Option<usize>, Instant)>| q.iter().map(|x| x.0).sum::<usize>();
        while let Some(l) = self.manual.front() {
            if used(&self.inflight) + l.len() + 1 > flow.rx_limit && !self.inflight.is_empty() {
                break;
            }
            // homing moves the head with the beam as it was left. Locked by an alarm, the beam is off and M5 is refused
            if l.starts_with("$H") && !self.state.starts_with("Alarm") && !std::mem::replace(&mut self.off_to_home, true) {
                self.manual.push_front(BEAM_OFF.into());
                continue;
            }
            let l = self.manual.pop_front().unwrap();
            if let Err(e) = self.link.write_all(format!("{l}\n").as_bytes()) {
                self.lost = true;
                h.console("error", format!("Connection lost: {e}"));
                return Next::Quit;
            }
            let again = self.last_jog.as_ref().is_some_and(|(j, at)| *j == l && at.elapsed() < SAME_JOG);
            if !again {
                h.console("tx", l.clone());
            }
            self.last_jog = l.starts_with("$J=").then(|| (l.clone(), Instant::now()));
            self.helps_asked += usize::from(l.trim() == "$");
            if l.starts_with("$H") {
                self.off_to_home = false;
                self.silent_after = self.opened.elapsed() + HOMING;
            }
            self.inflight.push_back((l.len() + 1, None, Instant::now()));
        }
        while self.prog.running && self.job_idx < self.job.len() {
            let l = &self.job[self.job_idx];
            if used(&self.inflight) + l.len() + 1 > flow.rx_limit && !self.inflight.is_empty() {
                break;
            }
            if let Err(e) = self.link.write_all(format!("{l}\n").as_bytes()) {
                self.lost = true;
                h.console("error", format!("Connection lost: {e}"));
                return Next::Quit;
            }
            self.inflight.push_back((l.len() + 1, Some(self.job_idx), Instant::now()));
            self.job_idx += 1;
            self.prog.sent = self.job_idx;
        }

        // ---- status polling
        if flow.poll_status && self.last_poll.elapsed() > Duration::from_millis(150) {
            if let Err(e) = self.link.write_all(b"?") {
                self.lost = true;
                h.console("error", format!("Connection lost: {e}"));
                return Next::Quit;
            }
            self.last_poll = Instant::now();
            if !self.answered && !self.nudged && self.inflight.is_empty() && !self.prog.running && self.opened.elapsed() > SILENT {
                self.nudged = true;
                let _ = self.link.write_all(b"\n");
                self.inflight.push_back((1, None, Instant::now()));
            }
            if !self.heard && self.opened.elapsed() > self.silent_after {
                self.heard = true; // said once
                let check = if self.link.describe().starts_with("serial") {
                    format!("Check that it's switched on, then check Speed (baud) in Device Settings ▸ Machine ▸ Connection: PiLight is using {}.", self.machine.baud)
                } else {
                    "Check that it's switched on, and its address and controller in Device Settings ▸ Machine.".into()
                };
                h.alert(format!("The laser isn't answering. {check}"));
            }
        }

        // ---- receive
        let mut buf = [0u8; 8192];
        match self.link.read(&mut buf) {
            Ok(n) => self.linebuf.extend_from_slice(&buf[..n]),
            Err(e) => {
                self.lost = true;
                h.console("error", format!("Connection lost: {e}"));
                return Next::Quit;
            }
        }
        while let Some(pos) = self.linebuf.iter().position(|&b| b == b'\n') {
            let raw: Vec<u8> = self.linebuf.drain(..=pos).collect();
            let mut line = String::from_utf8_lossy(&raw).trim().to_string();
            // read next, as a line of its own
            if let Some(at) = report_inside(&line) {
                let report = line.split_off(at) + "\n";
                self.linebuf.splice(..0, report.into_bytes());
            }
            if line.is_empty() {
                continue;
            }
            self.heard |= line.chars().all(|c| c == '\t' || (' '..='~').contains(&c));
            // Marlin (a Snapmaker Artisan set up as a GRBL laser, PiLight#143, 2026-12-22): it doesn't know GRBL's one-byte
            // commands, so Stop wouldn't stop it, and each status question spoils the line after it. Nothing more is sent.
            if !self.answered && line.contains("Unknown command: \"?") {
                let _ = self.link.write_all(b"\nM5\n");
                if self.prog.running {
                    self.job.clear();
                    self.prog.running = false;
                    crate::session::emit(&app, "laser-progress", self.prog.clone());
                }
                h.alert("This laser runs Marlin firmware, not GRBL: Stop and Pause wouldn't work on it. PiLight disconnected. Choose Marlin as its controller in Device Settings ▸ Machine, then connect again.".into());
                return Next::Quit;
            }
            if let Some(end) = self.flow.ends_on {
                if self.prog.running && line.contains(end) && self.job_idx >= self.job.len() && self.inflight.is_empty() {
                    self.end_said = true;
                }
            }
            // Help nobody here asked for: its `ok` isn't for a line of PiLight's. Counted as one, PiLight sent more than
            // GRBL had room for, and the job's lines arrived broken (error:25, error:3).
            if line.starts_with("[HLP:") {
                if self.helps_asked == 0 {
                    self.stray_help = true;
                    self.stray_ok = true;
                    continue;
                }
                self.helps_asked -= 1;
            }
            if self.stray_ok && !line.starts_with('<') {
                self.stray_ok = false;
                if line == "ok" {
                    continue;
                }
            }
            let prog = &mut self.prog;
            if !line.starts_with('<') {
                self.idle_since = None;
            }
            if let Some(n) = pilight_core::cluster::size_of(&line) {
                self.cluster = n;
            }
            if let Some(n) = pilight_core::cluster::buffer_of(&line) {
                self.room = n;
            }
            // its answer to PiLight's own question: no matter if it doesn't know it
            if self.asked == Asked::Waiting && self.inflight.front().is_some_and(|l| l.1.is_none()) && (line == "ok" || line.starts_with("error")) {
                self.asked = Asked::Done;
                self.inflight.pop_front();
                continue;
            }
            if line == "ok" || line.starts_with("error") {
                let of_job = self.inflight.pop_front().and_then(|l| l.1);
                if of_job.is_some() {
                    prog.acked += 1;
                }
                if line.starts_with("error") {
                    prog.errors += 1;
                    let at = of_job.filter(|_| prog.running).map(|i| format!(" (job line {})", i + 1)).unwrap_or_default();
                    h.console("error", format!("{}{at} — {}", line, grbl_error(&line)));
                    // a move or a power the laser didn't take: the rest would burn from the wrong place, or wrongly
                    // (the user, 2026-12-12)
                    let refused = of_job.filter(|_| prog.running).and_then(|i| Some((i, self.job.get(i)?.clone())));
                    if let Some((i, code)) = refused.filter(|(_, code)| burns_wrong_without(code)) {
                        self.stop(h);
                        h.alert(format!("The laser refused line {} of the job ({code}), so PiLight stopped it: {line}, {}.", i + 1, grbl_error(&line)));
                    }
                }
            } else if line.starts_with('<') {
                if let Some(mut st) = parse_status(&line, &self.machine) {
                    self.answered = true;
                    // jobs are placed from the work zero, so the head is too (PiLight#238)
                    self.work_zero = work_zero(&line).unwrap_or(self.work_zero);
                    if line.contains("MPos:") && self.work_zero != [0.0; 2] {
                        st.mx -= self.work_zero[0];
                        st.my -= self.work_zero[1];
                        (st.x, st.y) = self.machine.to_design(st.mx, st.my);
                    }
                    self.state = st.state.clone();
                    if !st.state.starts_with("Home") {
                        self.homing = None;
                    } else if self.homing.as_ref().is_none_or(|o| o.at != (st.mx, st.my)) {
                        let told_moves = self.homing.as_ref().is_some_and(|o| o.told_moves);
                        self.homing = Some(Homing { at: (st.mx, st.my), still_since: Instant::now(), told_still: false, told_moves });
                    }
                    if let Some(o) = self.homing.as_mut().filter(|o| !o.told_still && o.still_since.elapsed() > HOMING_STUCK) {
                        o.told_still = true;
                        let why = if self.pull_off == Some(0.0) {
                            " Its $27 is 0, so it never backs off the switches, and some lasers can't finish homing like that: try $27=3."
                        } else {
                            " Look whether a switch stays pressed."
                        };
                        h.console("error", format!("The laser says it's homing, but the head isn't moving. Stop ends it.{why}"));
                    }
                    self.overrides = st.overrides.or(self.overrides);
                    st.overrides = self.overrides;
                    if let Some((sent, tries)) = self.unlocking {
                        if !st.state.starts_with("Alarm") || prog.running || tries >= UNLOCK_TRIES {
                            self.unlocking = None;
                        } else if sent.elapsed() > UNLOCK_AGAIN && self.manual.is_empty() && self.inflight.len() <= 1 {
                            // the one before was never answered
                            self.inflight.clear();
                            self.manual.push_back("$X".into());
                            self.unlocking = Some((Instant::now(), tries + 1));
                        }
                    }
                    if prog.running && prog.acked >= prog.total && st.state == "Idle" {
                        self.idle_seen_after_job += 1;
                    }
                    if st.state != "Idle" {
                        self.idle_since = None;
                    } else if self.idle_since.is_none() {
                        self.idle_since = Some(Instant::now());
                    }
                    // once, when it stands still: running, it may be at a job of its own (from a memory card)
                    let on = st.s > 0.0;
                    let still = !prog.running && matches!(st.state.as_str(), "Idle" | "Hold");
                    if st.state.starts_with("Alarm") {
                        self.beam_checked = true;
                    }
                    crate::session::emit(&app, "laser-status", st);
                    if still && !self.beam_checked {
                        self.beam_checked = true;
                        if on {
                            self.reset_beam(h);
                        } else if self.state == "Idle" {
                            self.manual.push_front(BEAM_OFF.into());
                        }
                    }
                }
            } else if line.starts_with("ALARM") {
                h.console("error", format!("{line} — {}", grbl_alarm(&line)));
                // GRBL resets itself after an alarm: what it had is gone, and so are the answers (a failed homing's
                // would otherwise be waited for for good, and the next job never counted as done)
                self.inflight.clear();
                self.helps_asked = 0;
                self.homing = None;
                // nor do moves that were still waiting happen now: the head isn't where they were meant from
                self.manual.retain(|l| !l.starts_with("$J="));
                // a new alarm is the user's to look at
                self.unlocking = None;
                if prog.running {
                    self.job.clear();
                    prog.running = false;
                    crate::session::emit(&app, "laser-progress", prog.clone());
                }
            } else {
                // another welcome line, not from connecting or PiLight's own reset: it restarted by itself, so nothing
                // sent before will be answered. (The first can still be waiting to be read when a job starts.)
                let welcome = line.starts_with("Grbl") && line.contains("for help");
                let restarted = welcome && !self.unlock_after_reset && (self.welcomed || prog.acked > 0);
                self.welcomed |= welcome;
                if restarted {
                    self.inflight.clear();
                    self.helps_asked = 0;
                    if prog.running {
                        self.job.clear();
                        prog.running = false;
                        crate::session::emit(&app, "laser-progress", prog.clone());
                        h.console("error", "The laser restarted, so the job stopped.".into());
                    }
                }
                if line.starts_with("Grbl") && self.unlock_after_reset {
                    self.unlock_after_reset = false;
                    self.manual.push_back("$X".into());
                    self.unlocking = Some((Instant::now(), 1));
                }
                if let Some(v) = line.strip_prefix("$27=") {
                    self.pull_off = v.split(|c: char| c != '.' && !c.is_ascii_digit()).next().and_then(|v| v.parse().ok());
                }
                h.console("rx", line);
            }
        }

        // ---- unanswered lines: stop rather than guess
        if let (Some(limit), Some(front)) = (flow.ok_timeout, self.inflight.front()) {
            if front.2.elapsed() > limit {
                let in_job = front.1.is_some();
                let front_line = front.1.and_then(|i| self.job.get(i).cloned());
                self.inflight.clear();
                self.helps_asked = 0;
                if in_job && self.prog.running {
                    self.job.clear();
                    self.prog.running = false;
                    crate::session::emit(&app, "laser-progress", self.prog.clone());
                    // only the D-series can run its jobs over Wi-Fi instead (the S1 can't)
                    let wifi = if self.machine.family == "xtool-d" { " Try it over Wi-Fi." } else { "" };
                    h.console(
                        "error",
                        format!(
                            "The laser didn't answer line {} of the job ({}) within {:.0} s, so PiLight stopped the job.{wifi} Please copy this Console text and send it with Help ▸ Report a Problem…",
                            self.prog.sent,
                            front_line.unwrap_or_default(),
                            limit.as_secs_f64(),
                        ),
                    );
                } else {
                    h.console("error", "No reply from the machine to that command.".into());
                }
            }
        }

        if !self.inflight.is_empty() && self.idle_since.is_some_and(|t| t.elapsed() > UNANSWERED) && self.inflight.iter().all(|l| l.2.elapsed() > UNANSWERED) {
            let n = self.inflight.len();
            let of_job = self.prog.running && self.inflight.iter().any(|l| l.1.is_some());
            self.inflight.clear();
            self.helps_asked = 0;
            h.console("error", format!("The laser is idle but never answered {n} line{}; PiLight carries on without.", if n == 1 { "" } else { "s" }));
            // a line the laser never got is a side missing from a shape (a square came out as a triangle, 2026-12-19)
            if of_job && !self.told_unanswered {
                self.told_unanswered = true;
                let wifi = if self.link.describe().starts_with("tcp") { " Some lasers lose data over Wi-Fi: try the USB cable." } else { "" };
                h.alert(format!("The laser didn't answer part of the job, so lines may be missing from the result. Check it before you move the material.{wifi}"));
            }
            // a job with every line sent: the laser has done what it got
            if self.prog.running && self.job_idx >= self.job.len() {
                self.prog.errors += 1;
                self.prog.acked = self.prog.total;
            }
        }

        // ---- progress / completion (without status polls: finished when all lines are acknowledged)
        if self.prog.running && !flow.poll_status && self.job_idx >= self.job.len() && self.inflight.is_empty() && (flow.ends_on.is_none() || self.end_said) {
            self.idle_seen_after_job = 2;
        }
        if self.prog.running && self.idle_seen_after_job >= 2 {
            self.prog.running = false;
            self.prog.elapsed_s = self.job_started.elapsed().as_secs_f64();
            h.console("info", format!("Job complete in {:.1} s ({} errors)", self.prog.elapsed_s, self.prog.errors));
            crate::session::emit(&app, "laser-progress", self.prog.clone());
        }
        if self.prog.running && self.last_prog.elapsed() > Duration::from_millis(120) {
            self.prog.elapsed_s = self.job_started.elapsed().as_secs_f64();
            crate::session::emit(&app, "laser-progress", self.prog.clone());
            self.last_prog = Instant::now();
        }
        Next::Go
    }
}


/// The states GRBL 1.1 (and 0.9) begin a status report with.
const GRBL_STATES: &[&str] = &["Idle", "Run", "Hold", "Jog", "Alarm", "Door", "Check", "Home", "Sleep"];

/// Where a status report starts that came in the middle of another line: some boards (an MKS DLC32) answer `?` before they
/// have ended the line they're sending, "ok<Idle|MPos:…>". Read as one line, that `ok` was never counted (PiLight#238).
fn report_inside(line: &str) -> Option<usize> {
    let at = line.find('<').filter(|&i| i > 0 && line.ends_with('>'))?;
    let state = line[at + 1..].split(['|', ':', ',', '>']).next()?;
    GRBL_STATES.contains(&state).then_some(at)
}

/// Where the work zero is in machine coordinates, from a report that says so ("WCO:0.000,-225.000,0.000")
fn work_zero(line: &str) -> Option<[f64; 2]> {
    let v = line.trim_end_matches('>').split('|').find_map(|p| p.strip_prefix("WCO:"))?;
    let mut n = v.split(',').map(|x| x.parse::<f64>());
    Some([n.next()?.ok()?, n.next()?.ok()?])
}

pub(crate) fn parse_status(line: &str, m: &Machine) -> Option<Status> {
    let body = line.trim_start_matches('<').trim_end_matches('>');
    let mut parts = body.split('|');
    let state = parts.next()?.split(':').next()?.to_string();
    // A status report starts with GRBL's state. The Aliencell X1's Wi-Fi firmware also sends
    // "<MPos:x,y,z>" with no state (2026-12-08); read as a state, it made the laser flicker
    // between Idle and "MPos" at 0, 0. Lines without a known state are skipped.
    if !GRBL_STATES.contains(&state.as_str()) {
        return None;
    }
    let mut st = Status { state, ..Default::default() };
    for p in parts {
        if let Some(v) = p.strip_prefix("MPos:").or_else(|| p.strip_prefix("WPos:")) {
            let n: Vec<f64> = v.split(',').filter_map(|x| x.parse().ok()).collect();
            if n.len() >= 2 {
                st.mx = n[0];
                st.my = n[1];
            }
            if n.len() >= 3 {
                st.mz = n[2];
            }
        } else if let Some(v) = p.strip_prefix("FS:") {
            let n: Vec<f64> = v.split(',').filter_map(|x| x.parse().ok()).collect();
            st.feed = *n.first().unwrap_or(&0.0);
            st.s = *n.get(1).unwrap_or(&0.0);
        } else if let Some(v) = p.strip_prefix("Ov:") {
            // speed, rapid moves, power
            let n: Vec<u32> = v.split(',').filter_map(|x| x.parse().ok()).collect();
            if n.len() == 3 {
                st.overrides = Some([n[0], n[2]]);
            }
        }
    }
    let (x, y) = m.to_design(st.mx, st.my);
    st.x = x;
    st.y = y;
    st.has_pos = true;
    Some(st)
}

/// Does the rest of a job burn wrongly if the laser didn't take this line? Yes for moves, positioning and the beam
/// (M3, M4, M5, S, F). Not for air assist, fans and other outputs, pauses, `$` lines, or modes GRBL is in anyway (G21: a
/// controller that doesn't know it only works in mm).
fn burns_wrong_without(code: &str) -> bool {
    if code.starts_with('$') {
        return false;
    }
    // the line's G and M words, as whole numbers (G38.2 → 38)
    let words = |letter: char| {
        code.split(|c: char| c.eq_ignore_ascii_case(&letter))
            .skip(1)
            .filter_map(|w| w.trim_start().split(|c: char| !c.is_ascii_digit()).next()?.parse::<u32>().ok())
            .collect::<Vec<_>>()
    };
    let (g, m) = (words('G'), words('M'));
    if g.is_empty() && m.is_empty() {
        return true; // "X10Y5": the move before goes on
    }
    g.iter().any(|n| matches!(n, 0..=3 | 5 | 10 | 20 | 28 | 30 | 38 | 53..=59 | 90..=92)) || m.iter().any(|n| matches!(n, 3..=5))
}

pub(crate) fn grbl_error(l: &str) -> &'static str {
    match l.trim_start_matches("error:").parse::<u32>().unwrap_or(0) {
        1 => "G-code word missing a letter",
        2 => "Number missing or invalid",
        3 => "Unrecognized $ command",
        5 => "Homing is not enabled ($22)",
        8 => "Command needs the machine to be Idle",
        9 => "Locked by an alarm — unlock ($X) or home first",
        15 => "Jog would leave the work area",
        16 => "Invalid jog command",
        20 => "Unsupported G-code command",
        22 => "Feed rate not set",
        33 => "Invalid arc",
        _ => "See GRBL error table",
    }
}

pub(crate) fn grbl_alarm(l: &str) -> &'static str {
    match l.trim_start_matches("ALARM:").parse::<u32>().unwrap_or(0) {
        1 => "Hard limit triggered — position lost, re-home",
        2 => "Move would exceed the work area (soft limit)",
        3 => "Reset while moving — position may be lost, re-home",
        8 => "Homing failed: a switch stayed pressed. $27, how far the laser backs off it, may be too small. It stays locked until it homes ($H) or you unlock it ($X)",
        9 => "Homing failed: the head didn't reach a switch. If it went away from the switch, $23 (which way each axis homes) is wrong. It stays locked until it homes ($H) or you unlock it ($X)",
        _ => "Controller alarm",
    }
}

#[cfg(test)]
mod status_tests {
    use super::*;

    #[test]
    fn a_status_line_without_a_state_is_skipped() {
        let m = Machine::default();
        // The Aliencell X1 over Wi-Fi answers each "?" with both of these.
        assert!(parse_status("<MPos:-8.00,0.00,0.00>", &m).is_none());
        let st = parse_status("<Idle|WPos:-8.00,0.00,0.00|FS:0.0,0>", &m).unwrap();
        assert_eq!(st.state, "Idle");
        assert_eq!(st.mx, -8.0);
        // Every GRBL state still reads, sub-states included.
        for (line, state) in [("<Run|MPos:1,2,0>", "Run"), ("<Hold:0|MPos:1,2,0>", "Hold"), ("<Door:1|MPos:0,0,0>", "Door"), ("<Alarm|MPos:0,0,0>", "Alarm"), ("<Jog|MPos:0,0,0>", "Jog"), ("<Home|MPos:0,0,0>", "Home")] {
            assert_eq!(parse_status(line, &m).unwrap().state, state, "{line}");
        }
        assert!(parse_status("<>", &m).is_none());
        assert_eq!(work_zero("<Idle|MPos:3.000,-3.000,0.000|FS:0,0|WCO:0.000,-225.000,0.000>"), Some([0.0, -225.0]));
        assert_eq!(work_zero("<Idle|MPos:3.000,-3.000,0.000|FS:0,0>"), None);
    }
}

#[cfg(test)]
mod refused_tests {
    use super::burns_wrong_without;

    #[test]
    fn which_refused_lines_spoil_a_job() {
        for l in ["G0X10Y5", "G1X1S500F600", "X10Y5", "S200", "G3X1Y1I0J1", "M4 S0", "M5", "M03", "G90", "G91", "G92 X0", "g1 x5", "M8 G1 X5"] {
            assert!(burns_wrong_without(l), "{l}");
        }
        for l in ["M8", "M9", "M106 S255", "M107", "G4 P0.5", "G21", "$32=1", "M62 P2", "G64", "T1 M6"] {
            assert!(!burns_wrong_without(l), "{l}");
        }
    }
}
