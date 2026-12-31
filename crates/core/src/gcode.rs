//! Job → GRBL 1.1 G-code, plus a time/length estimate.

use std::fmt::Write;

use serde::Serialize;

use crate::arcs;
use crate::geom::BBox;
use crate::machine::{Controller, Machine, Motion};
use crate::model::{LayerMode, Pt};
use crate::plan::Job;

pub fn num(v: f64) -> String {
    let mut s = format!("{:.3}", v);
    if s.contains('.') {
        while s.ends_with('0') {
            s.pop();
        }
        if s.ends_with('.') {
            s.pop();
        }
    }
    if s == "-0" {
        s = "0".into();
    }
    s
}

/// Arc-fitting tolerance, mm.
pub(crate) const ARC_TOL: f64 = 0.02;

/// Controller-specific lines around the motion body.
pub struct Dialect {
    /// lines before `G21`/`G90` (machine setup)
    pub header: Vec<String>,
    /// lines after the laser is switched off (park, end of program)
    pub footer: Vec<String>,
}

impl Dialect {
    pub fn grbl(job: &Job, m: &Machine) -> Self {
        let end = crate::machine::GcodeBlocks::lines(&m.gcode.end);
        if !end.is_empty() {
            // the manufacturer's end block parks and finishes the machine itself
            return Dialect { header: vec![], footer: end };
        }
        let back = m.rest_at(job.start).map(|(x, y)| format!("G0 X{} Y{}", num(x), num(y)));
        Dialect { header: vec![], footer: back.into_iter().chain(["M2".into()]).collect() }
    }
}

pub fn emit_grbl(job: &Job, m: &Machine) -> String {
    emit_grbl_counted(job, m, &mut 0)
}

pub fn emit_grbl_counted(job: &Job, m: &Machine, arc_count: &mut usize) -> String {
    emit_gcode(job, m, &Dialect::grbl(job, m), arc_count)
}

/// Converts distances along a cylinder's surface (the design's Y) into the
/// rotary's motion, keeping the job's top edge where it was placed.
pub struct RotaryMap {
    /// machine units per surface mm (Y mm, or A degrees)
    k: f64,
    /// design Y of the job's top edge
    y0: f64,
    sign: f64,
    axis_a: bool,
}

impl RotaryMap {
    pub fn new(job: &Job, m: &Machine) -> Option<RotaryMap> {
        let r = &m.rotary;
        if !r.enabled || m.motion != Motion::Gantry {
            return None;
        }
        let y0 = job.sections.iter().flat_map(|s| s.moves.iter()).map(|mv| mv.y).fold(f64::INFINITY, f64::min);
        Some(RotaryMap {
            k: r.units_per_surface_mm(),
            y0: if y0.is_finite() { y0 } else { 0.0 },
            sign: if r.reverse { -1.0 } else { 1.0 },
            axis_a: r.axis == crate::machine::RotaryAxis::A,
        })
    }
    /// Design point → machine X, Y and (A-axis mode) A.
    pub fn map(&self, m: &Machine, x: f64, y: f64) -> (f64, f64, Option<f64>) {
        let d = self.sign * self.k * (y - self.y0);
        if self.axis_a {
            let (mx, my) = m.to_machine(x, self.y0);
            (mx, my, Some(d))
        } else {
            let (mx, my) = m.to_machine(x, self.y0 + d);
            (mx, my, None)
        }
    }
    /// Feed that gives the layer's speed *on the surface*: GRBL times a move
    /// by its machine-space length, which differs from the surface length.
    pub fn feed(&self, from: (f64, f64), to: (f64, f64), feed: f64) -> f64 {
        let (dx, ds) = (to.0 - from.0, to.1 - from.1);
        let surface = dx.hypot(ds);
        if surface < 1e-9 {
            return feed;
        }
        feed * dx.hypot(self.k * ds) / surface
    }
}

/// mm: a cut this short is less than half a motor step on common lasers. It's left out, as some controllers stop at a
/// move that goes nowhere (PiLight#259); what follows starts from where the head is, so nothing shifts.
const NO_MOVE: f64 = 0.005;

/// mm: where cuts go is rounded to this, as no laser places a cut finer (the user, 2026-12-29). Not for engraving: at a
/// line interval of 0.085 mm the lines would come out unevenly spaced.
const CUT_STEP: f64 = 0.01;

/// An arc's end and center for a start and end that were rounded: both have to be as far from the center, or GRBL refuses
/// the arc (error 33). The center moves by a hair to make it so; where it would take more (nearly a full circle, whose
/// ends almost meet), the end is put on the circle instead.
fn even_arc(from: [f64; 2], end: [f64; 2], c: [f64; 2]) -> ([f64; 2], [f64; 2]) {
    let (dx, dy) = (end[0] - from[0], end[1] - from[1]);
    let len = dx.hypot(dy);
    if len > 0.0 {
        let off = ((c[0] - (from[0] + end[0]) / 2.0) * dx + (c[1] - (from[1] + end[1]) / 2.0) * dy) / len;
        if off.abs() <= CUT_STEP {
            return (end, [c[0] - off * dx / len, c[1] - off * dy / len]);
        }
    }
    let r = (from[0] - c[0]).hypot(from[1] - c[1]);
    let d = (end[0] - c[0]).hypot(end[1] - c[1]).max(1e-9);
    ([c[0] + (end[0] - c[0]) * r / d, c[1] + (end[1] - c[1]) * r / d], c)
}

pub fn emit_gcode(job: &Job, m: &Machine, dialect: &Dialect, arc_count: &mut usize) -> String {
    // a torch is never left to S0 between cuts, whatever the board
    if crate::plasma::is_plasma(m) {
        return crate::plasma::emit(job, m, arc_count);
    }
    if crate::blade::is_blade(m) {
        return crate::blade::emit(job, m);
    }
    let mut out = String::with_capacity(job.sections.iter().map(|s| s.moves.len() * 24).sum::<usize>() + 512);
    let blocks = &m.gcode;
    for l in crate::machine::GcodeBlocks::lines(&blocks.header) {
        let _ = writeln!(out, "{l}");
    }
    let _ = writeln!(out, "; PiLight G-code for {}", m.name);
    let _ = writeln!(out, "; Work area {}×{} mm, origin {:?}", num(m.bed_w), num(m.bed_h), m.origin);
    for l in &dialect.header {
        let _ = writeln!(out, "{l}");
    }
    for l in crate::machine::GcodeBlocks::lines(&blocks.start) {
        let _ = writeln!(out, "{l}");
    }
    out.push_str("G21\nG90\n");
    let pwr = if m.dynamic_power { "M4" } else { "M3" };
    if blocks.fire_codes {
        let _ = writeln!(out, "{pwr} S0");
    }
    page_gcode(&mut out, m, "start");
    let air_on = if blocks.air_on.trim().is_empty() { "M8".to_string() } else { blocks.air_on.trim().to_string() };
    let air_off = if blocks.air_off.trim().is_empty() { "M9".to_string() } else { blocks.air_off.trim().to_string() };
    // the device's lines after each rapid move; the next move states its G again
    let after_rapid = crate::machine::GcodeBlocks::lines(&blocks.after_rapid);

    let mut last_g = -1i32;
    let mut last_f = -1i64;
    let mut last_s = -1i64;
    let (sx, sy) = m.to_machine(job.start.x, job.start.y);
    let mut cur = [sx, sy];
    let rotary = RotaryMap::new(job, m);
    if let Some(r) = &rotary {
        let ro = &m.rotary;
        let _ = writeln!(
            out,
            "; Rotary: {:?} on {}, object Ø{} mm, {} units per surface mm",
            ro.kind,
            if r.axis_a { "A axis (degrees)" } else { "Y port" },
            num(ro.object_diameter),
            num(r.k)
        );
    }
    let mut prev_design = (job.start.x, job.start.y);
    // focus depth so far; Z moves are relative, so the job ends where it began
    let mut depth = 0.0f64;
    let z_dir = if m.z_reverse { 1.0 } else { -1.0 };
    let z_to = |out: &mut String, want: f64, depth: &mut f64| {
        if m.z_axis && (want - *depth).abs() > 1e-9 {
            let _ = writeln!(out, "G91\nG0 Z{}\nG90", num((want - *depth) * z_dir));
            *depth = want;
            true
        } else {
            false
        }
    };
    // the laser's own layer fields: G-code before a layer's first section and after its last
    let mut open_layer: Option<&crate::model::Layer> = None;
    for sec in &job.sections {
        let l = &sec.layer;
        if open_layer.map(|o| o.id != l.id).unwrap_or(true) {
            let from = out.len();
            if let Some(o) = open_layer {
                custom_gcode(&mut out, m, o, false);
            }
            custom_gcode(&mut out, m, l, true);
            forget(&out[from..], &mut last_s, &mut last_f);
            open_layer = Some(l);
            last_g = -1;
        }
        if z_to(&mut out, sec.depth, &mut depth) {
            let _ = writeln!(out, "; focus {} mm below the surface", num(sec.depth));
            last_g = -1;
        }
        let mode = match l.mode {
            LayerMode::Line => "line",
            LayerMode::Fill => "fill",
            LayerMode::Image => "image",
            LayerMode::Tool => "tool",
            LayerMode::Inner => "inner engraving",
        };
        let _ = writeln!(
            out,
            "; Layer '{}' ({mode}) {} mm/s, {}% power, {} pass(es)",
            l.name,
            num(l.speed),
            num(l.power_max),
            l.passes.max(1)
        );
        if m.motion == Motion::Galvo {
            let _ = writeln!(out, "; galvo: frequency {} kHz, pulse {} ns", num(l.frequency_khz), num(l.pulse_ns));
        }
        if sec.repeat > 1 {
            // only lasers that repeat layers themselves get these (their job file holds one pass)
            let _ = writeln!(out, "; one pass below; the laser runs it {} times", sec.repeat);
        }
        let air = if l.air_assist { &air_on } else { &air_off };
        let _ = writeln!(out, "{air}");
        forget(air, &mut last_s, &mut last_f);
        let moves = &*sec.moves.list();
        if let Some(r) = &rotary {
            // rotary: straight segments only (arcs would be distorted), surface-speed feeds
            let mut at = String::new();
            for mv in moves {
                let (x, y, a) = r.map(m, mv.x, mv.y);
                let axes = match a {
                    Some(a) => format!("X{}A{}", num(x), num(a)),
                    None => format!("X{}Y{}", num(x), num(y)),
                };
                if !mv.rapid && axes == at {
                    prev_design = (mv.x, mv.y);
                    continue; // goes nowhere: see NO_MOVE
                }
                at.clone_from(&axes);
                if mv.rapid {
                    if last_g != 0 {
                        out.push_str("G0");
                        last_g = 0;
                    }
                    let _ = writeln!(out, "{axes}");
                    if !after_rapid.is_empty() {
                        for l in &after_rapid {
                            let _ = writeln!(out, "{l}");
                            forget(l, &mut last_s, &mut last_f);
                        }
                        last_g = -1;
                    }
                } else {
                    if last_g != 1 {
                        out.push_str("G1");
                        last_g = 1;
                    }
                    out.push_str(&axes);
                    let s_val = (mv.power * m.s_max).round() as i64;
                    if s_val != last_s {
                        let _ = write!(out, "S{s_val}");
                        last_s = s_val;
                    }
                    let f_val = r.feed(prev_design, (mv.x, mv.y), mv.feed).round().max(1.0) as i64;
                    if f_val != last_f {
                        let _ = write!(out, "F{f_val}");
                        last_f = f_val;
                    }
                    out.push('\n');
                }
                prev_design = (mv.x, mv.y);
            }
            continue;
        }
        let cuts = l.mode == LayerMode::Line;
        let rounded = |p: [f64; 2]| if cuts { p.map(|v| (v / CUT_STEP).round() * CUT_STEP) } else { p };
        let mut i = 0;
        while i < moves.len() {
            let mv = moves[i];
            if mv.rapid {
                let (x, y) = m.to_machine(mv.x, mv.y);
                let [x, y] = rounded([x, y]);
                if last_g != 0 {
                    out.push_str("G0");
                    last_g = 0;
                }
                let _ = writeln!(out, "X{}Y{}", num(x), num(y));
                if !after_rapid.is_empty() {
                    for l in &after_rapid {
                        let _ = writeln!(out, "{l}");
                        forget(l, &mut last_s, &mut last_f);
                    }
                    last_g = -1;
                }
                cur = [x, y];
                i += 1;
                continue;
            }
            // a run of cuts at the same power and feed can be arc-fitted
            let mut j = i;
            while j < moves.len() && !moves[j].rapid && moves[j].power == mv.power && moves[j].feed == mv.feed {
                j += 1;
            }
            let mut pts: Vec<[f64; 2]> = Vec::with_capacity(j - i + 1);
            pts.push(cur);
            for q in &moves[i..j] {
                let (x, y) = m.to_machine(q.x, q.y);
                let last = pts[pts.len() - 1];
                let (a, b) = (rounded([x, y]), rounded(last));
                if (a[0] - b[0]).hypot(a[1] - b[1]) >= NO_MOVE {
                    pts.push([x, y]);
                }
            }
            let segs = if m.arc_fitting && pts.len() > 3 {
                arcs::fit_arcs(&pts, ARC_TOL)
            } else {
                pts[1..].iter().map(|p| arcs::Seg::Line(*p)).collect()
            };
            let s_val = (mv.power * m.s_max).round() as i64;
            let f_val = mv.feed.round() as i64;
            for seg in segs {
                let end = match seg {
                    arcs::Seg::Line(e) => {
                        let e = rounded(e);
                        if last_g != 1 {
                            out.push_str("G1");
                            last_g = 1;
                        }
                        let _ = write!(out, "X{}Y{}", num(e[0]), num(e[1]));
                        e
                    }
                    arcs::Seg::Arc { end, center, ccw } => {
                        let (end, center) = if cuts { even_arc(cur, rounded(end), center) } else { (end, center) };
                        // arcs always name G2/G3 (I/J are not modal)
                        last_g = if ccw { 3 } else { 2 };
                        let _ = write!(
                            out,
                            "G{}X{}Y{}I{}J{}",
                            last_g,
                            num(end[0]),
                            num(end[1]),
                            num(center[0] - cur[0]),
                            num(center[1] - cur[1])
                        );
                        *arc_count += 1;
                        end
                    }
                };
                if s_val != last_s {
                    let _ = write!(out, "S{s_val}");
                    last_s = s_val;
                }
                if f_val != last_f {
                    let _ = write!(out, "F{f_val}");
                    last_f = f_val;
                }
                out.push('\n');
                cur = end;
            }
            i = j;
        }
    }
    if let Some(o) = open_layer {
        custom_gcode(&mut out, m, o, false);
    }
    let _ = writeln!(out, "{air_off}");
    if blocks.fire_codes {
        out.push_str("M5\n");
    }
    // back to the focus the job started at
    z_to(&mut out, 0.0, &mut depth);
    page_gcode(&mut out, m, "end");
    for l in &dialect.footer {
        // with a rotary, "park" means turning back to the job's start, not to machine zero
        if rotary.is_some() && l.starts_with("G0") {
            continue;
        }
        let _ = writeln!(out, "{l}");
    }
    if let Some(r) = &rotary {
        let (x, y, a) = r.map(m, job.start.x, r.y0);
        match a {
            Some(_) => {
                let _ = writeln!(out, "G0 X{} A0", num(x));
            }
            None => {
                let _ = writeln!(out, "G0 X{} Y{}", num(x), num(y));
            }
        }
    }
    out
}

/// Lines of the laser's own (a layer field's, air assist's) may set S or F for something else (M106 S255: a fan), and
/// some firmware keeps that for the next cut too: that cut then states its own power and speed again.
fn forget(lines: &str, last_s: &mut i64, last_f: &mut i64) {
    for code in lines.lines().map(|l| l.split([';', '(']).next().unwrap_or("")) {
        if code.contains(['S', 's']) {
            *last_s = -1;
        }
        if code.contains(['F', 'f']) {
            *last_f = -1;
        }
    }
}

/// The G-code a laser's own layer fields send before (or after) a layer, with the layer's values filled in.
fn custom_gcode(out: &mut String, m: &Machine, l: &crate::model::Layer, before: bool) {
    if m.custom_fields.is_empty() {
        return;
    }
    let values: std::collections::BTreeMap<String, f64> =
        m.custom_fields.iter().map(|f| (f.key.clone(), l.custom.get(&f.key).copied().unwrap_or(f.default))).collect();
    for f in &m.custom_fields {
        let t = if before { &f.send.gcode_before } else { &f.send.gcode_after };
        template_lines(out, &f.key, t, &values);
    }
}

/// The G-code the manufacturer's Device Settings pages send at the job's start (or end), with the laser's values.
fn page_gcode(out: &mut String, m: &Machine, at: &str) {
    for p in m.page_sends.iter().filter(|p| p.at == at) {
        template_lines(out, &p.key, &p.gcode, &p.values);
    }
}

/// Template lines written out; `$` lines are dropped (a device never changes the controller's settings) and a line
/// that can't be worked out becomes a comment.
fn template_lines(out: &mut String, key: &str, t: &str, values: &std::collections::BTreeMap<String, f64>) {
    for line in t.lines().map(str::trim).filter(|x| !x.is_empty()) {
        if line.contains('$') {
            continue;
        }
        match expand_template(line, values) {
            Ok(g) => {
                let _ = writeln!(out, "{g}");
            }
            Err(e) => {
                let _ = writeln!(out, "; {key}: {e}");
            }
        }
    }
}

/// A template line with each `{…}` worked out: numbers, the fields' keys, + − × ÷ and brackets ("M106 S{fan*2.55}").
pub fn expand_template(line: &str, values: &std::collections::BTreeMap<String, f64>) -> Result<String, String> {
    let mut out = String::new();
    let mut rest = line;
    while let Some(a) = rest.find('{') {
        out.push_str(&rest[..a]);
        let b = rest[a..].find('}').ok_or("a { without its }")? + a;
        let v = Expr { s: rest[a + 1..b].as_bytes(), i: 0, values }.whole()?;
        out.push_str(&num(v));
        rest = &rest[b + 1..];
    }
    out.push_str(rest);
    Ok(out)
}

struct Expr<'a> {
    s: &'a [u8],
    i: usize,
    values: &'a std::collections::BTreeMap<String, f64>,
}

impl Expr<'_> {
    fn whole(mut self) -> Result<f64, String> {
        let v = self.sum()?;
        self.ws();
        if self.i < self.s.len() {
            return Err(format!("can't read \"{}\"", String::from_utf8_lossy(&self.s[self.i..])));
        }
        if !v.is_finite() {
            return Err("the value isn't a number (divided by 0?)".into());
        }
        Ok(v)
    }
    fn ws(&mut self) {
        while self.i < self.s.len() && self.s[self.i].is_ascii_whitespace() {
            self.i += 1;
        }
    }
    fn peek(&mut self) -> Option<u8> {
        self.ws();
        self.s.get(self.i).copied()
    }
    fn sum(&mut self) -> Result<f64, String> {
        let mut v = self.product()?;
        while let Some(c @ (b'+' | b'-')) = self.peek() {
            self.i += 1;
            let r = self.product()?;
            v = if c == b'+' { v + r } else { v - r };
        }
        Ok(v)
    }
    fn product(&mut self) -> Result<f64, String> {
        let mut v = self.unary()?;
        while let Some(c @ (b'*' | b'/')) = self.peek() {
            self.i += 1;
            let r = self.unary()?;
            v = if c == b'*' { v * r } else { v / r };
        }
        Ok(v)
    }
    fn unary(&mut self) -> Result<f64, String> {
        match self.peek() {
            Some(b'-') => {
                self.i += 1;
                Ok(-self.unary()?)
            }
            Some(b'(') => {
                self.i += 1;
                let v = self.sum()?;
                if self.peek() != Some(b')') {
                    return Err("a ( without its )".into());
                }
                self.i += 1;
                Ok(v)
            }
            Some(c) if c.is_ascii_digit() || c == b'.' => {
                let st = self.i;
                while self.i < self.s.len() && (self.s[self.i].is_ascii_digit() || self.s[self.i] == b'.') {
                    self.i += 1;
                }
                std::str::from_utf8(&self.s[st..self.i]).unwrap().parse().map_err(|_| "a number it can't read".to_string())
            }
            Some(c) if c.is_ascii_alphabetic() || c == b'_' => {
                let st = self.i;
                while self.i < self.s.len() && (self.s[self.i].is_ascii_alphanumeric() || self.s[self.i] == b'_') {
                    self.i += 1;
                }
                let k = std::str::from_utf8(&self.s[st..self.i]).unwrap();
                self.values.get(k).copied().ok_or_else(|| format!("no field \"{k}\""))
            }
            _ => Err("something missing".into()),
        }
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub time_s: f64,
    pub cut_mm: f64,
    pub travel_mm: f64,
    pub moves: usize,
    /// G2/G3 arcs in the emitted G-code
    pub arcs: usize,
    pub bbox: BBox,
}

/// Seconds for one move of `d` mm at `feed` mm/min, starting and ending at rest
/// (trapezoid, or triangle when it's too short to reach speed).
pub fn move_time(d: f64, feed: f64, accel: f64) -> f64 {
    let a = accel.max(1.0);
    let v = (feed / 60.0).max(0.01);
    if d > v * v / a { d / v + v / a } else { 2.0 * (d / a).sqrt() }
}

/// A move of the job with how long it takes.
pub struct Timed {
    /// its section in the job
    pub section: usize,
    pub from: Pt,
    pub mv: crate::plan::Mv,
    pub len: f64,
    /// seconds
    pub t: f64,
}

/// GRBL's junction deviation ($11), mm: how far from a corner the head may be thought to round it, which sets how fast it
/// takes the corner. Its default, and what the lasers we have logs of are set to.
const JUNCTION_DEVIATION: f64 = 0.01;
/// The straight runs planned together; the head is taken to stop after so many (a real controller plans fewer)
const PLANNED_RUNS: usize = 4096;

/// One straight run of the job: its moves, and what limits its speed.
struct Run {
    dir: (f64, f64),
    /// mm/s
    speed: f64,
    len: f64,
    /// mm/s² along it
    accel: f64,
    /// the fastest it can be entered (mm/s)²: the corner before it
    enter: f64,
    /// cutting, so gentle bends are sent as G2/G3 arcs on a laser that takes them
    cut: bool,
    moves: Vec<Timed>,
}

/// Seconds for `len` mm entered at `v0` and left at `v1`, no faster than `v` (mm/s), at `a` mm/s². `v1` can be reached.
fn run_time(len: f64, v0: f64, v1: f64, v: f64, a: f64) -> f64 {
    // the speed where speeding up meets slowing down
    let peak = (a * len + (v0 * v0 + v1 * v1) / 2.0).sqrt().max(v0).max(v1);
    if peak <= v {
        return ((peak - v0) + (peak - v1)) / a;
    }
    let ramps = (2.0 * v * v - v0 * v0 - v1 * v1) / (2.0 * a);
    ((v - v0) + (v - v1)) / a + (len - ramps).max(0.0) / v
}

/// Time the runs together, from rest to rest, as the controller plans them, and hand each on.
fn plan_runs(runs: &mut Vec<Run>, f: &mut impl FnMut(&[Timed])) {
    // from the end back: slow enough at each corner to manage the next ones
    let mut next = 0.0_f64;
    for r in runs.iter_mut().rev() {
        r.enter = r.enter.min(next + 2.0 * r.accel * r.len);
        next = r.enter;
    }
    let mut v2 = 0.0_f64;
    for i in 0..runs.len() {
        let after = runs.get(i + 1).map_or(0.0, |n| n.enter);
        let r = &mut runs[i];
        // no faster than it could have sped up
        let out = after.min(v2 + 2.0 * r.accel * r.len);
        let t = if r.len > 0.0 { run_time(r.len, v2.sqrt(), out.sqrt(), r.speed, r.accel) } else { 0.0 };
        for mv in &mut r.moves {
            mv.t = if r.len > 0.0 { t * mv.len / r.len } else { 0.0 };
        }
        f(&r.moves);
        v2 = out;
    }
    runs.clear();
}

/// Go through the job's moves in order with their times, one straight run at a time. Moves that carry straight on at
/// the same feed are one run (a picture row is many short on/off moves in one line). Before 2026-12-02 each move was
/// timed from rest, which made a 30 mm dithered picture on the P3 (accel 3000) 7 min 54 s instead of xTool Studio's
/// 1 min 20 s.
///
/// Between runs the head slows down for the corner as GRBL does (junction deviation), with each axis's own acceleration
/// where the laser gave them. Until 2026-12-27 it was taken to stop at every bend, so curves took three times as long as
/// on the laser (PiLight#234).
///
/// A galvo's mirrors have no head to speed up and stop: see `for_each_galvo_move`.
pub fn for_each_run(job: &Job, m: &Machine, mut f: impl FnMut(&[Timed])) {
    if m.motion == Motion::Galvo {
        return for_each_galvo_move(job, m, f);
    }
    // a laser that runs layers at their own acceleration (xTool P-series: lines vs pictures)
    let plugin = crate::plugin::plugin_for(m);
    let accel_of = |sec: &crate::plan::Section| -> f64 { plugin.accel_for(&sec.layer, m).max(1.0) };
    let [ax, ay] = m.axis_accel;
    // the axes' own, unless the acceleration has been changed since
    let axes = (ax > 0.0 && ay > 0.0 && (ax.min(ay) - m.accel).abs() < 1e-6 * m.accel).then_some((ax.max(1.0), ay.max(1.0)));
    let along = |d: (f64, f64), a: f64| match axes {
        Some((x, y)) if (a - m.accel).abs() < 1e-9 => (x / d.0.abs().max(1e-9)).min(y / d.1.abs().max(1e-9)),
        _ => a,
    };
    let mut runs: Vec<Run> = Vec::new();
    let mut pos = job.start;
    let mut last = f64::NAN;
    for (section, sec) in job.sections.iter().enumerate() {
        let a = accel_of(sec);
        // another acceleration: from rest
        if (a - last).abs() > 1e-9 {
            plan_runs(&mut runs, &mut f);
        }
        last = a;
        // the P3's acceleration for pictures was fitted to real ones with a stop at each end of a row (`BITMAP_ACCEL`)
        let stops = crate::xtool_p3::p_series_rules(m) && crate::xtool_v2::raster_kind(&sec.layer).is_some();
        for mv in &sec.moves {
            let p = Pt::new(mv.x, mv.y);
            let len = p.dist(pos);
            let timed = Timed { section, from: pos, mv, len, t: 0.0 };
            pos = p;
            if len <= 1e-9 {
                match runs.last_mut() {
                    Some(r) => r.moves.push(timed),
                    None => f(&[timed]),
                }
                continue;
            }
            let dir = ((p.x - timed.from.x) / len, (p.y - timed.from.y) / len);
            let speed = (mv.feed / 60.0).max(0.01);
            let cut = !mv.rapid && mv.power > 0.0;
            let mut enter = 0.0;
            if let Some(r) = runs.last_mut() {
                let cos = (r.dir.0 * dir.0 + r.dir.1 * dir.1).clamp(-1.0, 1.0);
                if (r.speed - speed).abs() < 1e-8 && cos > 0.9998 {
                    r.len += len;
                    r.cut |= cut;
                    r.moves.push(timed);
                    continue;
                }
                let slower = r.speed.min(speed).powi(2);
                // the sine of half the angle between the two lines: 1 straight on, 0 back the way it came
                let half = (0.5 * (1.0 + cos)).sqrt();
                enter = if stops || half < 1e-3 {
                    0.0
                } else if half > 1.0 - 1e-9 {
                    slower
                } else {
                    let turn = (dir.0 - r.dir.0, dir.1 - r.dir.1);
                    let n = turn.0.hypot(turn.1);
                    let v2 = along((turn.0 / n, turn.1 / n), a) * JUNCTION_DEVIATION * half / (1.0 - half);
                    // a curve sent as an arc: GRBL cuts it into pieces finer than ours ($12, 0.002 mm off the curve
                    // instead of 0.01), and takes the smaller bends between them faster
                    let arc = m.arc_fitting && r.cut && cut && cos > 0.94;
                    slower.min(if arc { 5.0 * v2 } else { v2 })
                };
            }
            if runs.len() >= PLANNED_RUNS {
                plan_runs(&mut runs, &mut f);
                enter = 0.0;
            }
            runs.push(Run { dir, speed, len, accel: along(dir, a), enter, cut, moves: vec![timed] });
        }
    }
    plan_runs(&mut runs, &mut f);
}

/// A galvo job's moves in order with their times, as its card runs them (`bsl::job_moves`): a line at its speed and
/// then the corner's delay, or the laser-off one where the line ends; a laser-off move at the jump speed and then the
/// short or long jump delay. No acceleration: timed as a gantry's head, a 70-minute relief said nearly 8 hours.
fn for_each_galvo_move(job: &Job, m: &Machine, mut f: impl FnMut(&[Timed])) {
    let mut pos = job.start;
    for (section, sec) in job.sections.iter().enumerate() {
        // a layer with its own delays (the delay test)
        let g = m.galvo.for_layer(&sec.layer);
        let mut moves = sec.moves.iter().peekable();
        while let Some(mv) = moves.next() {
            let to = Pt::new(mv.x, mv.y);
            let len = to.dist(pos);
            let us = if len <= 1e-9 {
                0.0
            } else if !mv.rapid && mv.power > 0.0 {
                let wait = match moves.peek() {
                    // a BSL card is told each pause (`bsl::corner_delay`)
                    Some(n) if !n.rapid && n.power > 0.0 && m.controller == Controller::Bsl => crate::bsl::corner_delay(g.polygon_delay, (pos.x, pos.y), (to.x, to.y), (n.x, n.y)),
                    Some(n) if !n.rapid && n.power > 0.0 => g.polygon_delay,
                    _ => g.laser_off_delay,
                };
                len / (mv.feed / 60.0).max(0.1) * 1e6 + wait
            } else {
                len / g.jump_speed.max(1.0) * 1e6 + if len > g.jump_distance_limit { g.max_jump_delay } else { g.min_jump_delay }
            };
            f(&[Timed { section, from: pos, mv, len, t: us.max(0.0) / 1e6 }]);
            pos = to;
        }
    }
}

/// Seconds for each move of the job, in order (see `for_each_run`).
pub fn move_times(job: &Job, m: &Machine) -> Vec<f64> {
    let mut out = Vec::new();
    for_each_run(job, m, |run| out.extend(run.iter().map(|mv| mv.t)));
    out
}

impl Stats {
    pub fn new() -> Self {
        Stats { bbox: BBox::empty(), ..Default::default() }
    }
    /// Count a run of moves.
    pub fn add(&mut self, job: &Job, run: &[Timed]) {
        for mv in run {
            // a section the laser repeats itself counts each time it runs (the first move's way in is timed once)
            let repeat = job.sections[mv.section].repeat.max(1);
            let r = repeat as f64;
            self.time_s += mv.t * r;
            if mv.mv.power > 0.0 {
                self.cut_mm += mv.len * r;
                self.bbox.add(mv.from);
                self.bbox.add(Pt::new(mv.mv.x, mv.mv.y));
            } else {
                self.travel_mm += mv.len * r;
            }
            self.moves += repeat as usize;
        }
    }
}

pub fn estimate(job: &Job, m: &Machine) -> Stats {
    let mut st = Stats::new();
    for_each_run(job, m, |run| st.add(job, run));
    st
}

#[cfg(test)]
mod timing_tests {
    use super::*;

    #[test]
    fn a_picture_row_is_one_run() {
        use crate::plan::{Job, Mv, Section};
        // 100 on/off moves of 0.1 mm in one line at 300 mm/s: timed like one 10 mm move
        let moves: Vec<Mv> = (1..=100).map(|i| Mv { x: i as f64 * 0.1, y: 0.0, power: if i % 2 == 0 { 0.5 } else { 0.0 }, feed: 18000.0, rapid: false }).collect();
        let job = Job { sections: vec![Section { layer: Default::default(), moves: moves.into(), depth: 0.0, repeat: 1 }], ..Default::default() };
        let m = Machine { accel: 3000.0, ..Default::default() };
        let t = estimate(&job, &m).time_s;
        assert!((t - move_time(10.0, 18000.0, 3000.0)).abs() < 1e-9, "{t}");
        assert!((move_times(&job, &m).iter().sum::<f64>() - t).abs() < 1e-9);
    }

    /// PiLight#259: a cut that goes nowhere isn't sent, and what follows still ends where it was drawn.
    #[test]
    fn cuts_too_short_to_move_are_left_out() {
        use crate::plan::{Job, Mv, Section};
        let mv = |x: f64, y: f64, rapid: bool| Mv { x, y, power: if rapid { 0.0 } else { 0.5 }, feed: 1200.0, rapid };
        // a line, a step of 0.001 mm, half a circle, the same point again, and on; then many tiny steps that add up
        let mut moves = vec![mv(30.0, 30.0, true), mv(40.0, 30.0, false), mv(40.0, 30.001, false)];
        moves.extend((1..=60).map(|i| (i as f64 / 60.0 * std::f64::consts::PI).sin_cos()).map(|(s, c)| mv(40.0 + 8.0 * s, 38.0 - 8.0 * c, false)));
        moves.extend([mv(40.0, 46.0, false), mv(30.0, 46.0, false)]);
        moves.extend((1..=1000).map(|i| mv(30.0, 46.0 + i as f64 * 0.002, false)));
        let job = Job { sections: vec![Section { layer: Default::default(), moves: moves.into(), depth: 0.0, repeat: 1 }], ..Default::default() };
        for arc_fitting in [true, false] {
            let m = Machine { origin: crate::machine::Origin::RearLeft, arc_fitting, ..Default::default() };
            let g = emit_grbl(&job, &m);
            let at = |l: &str, k: char| -> Option<f64> { l.split_once(k)?.1.split(|c: char| c.is_ascii_uppercase()).next()?.parse().ok() };
            let ends: Vec<(f64, f64)> = g.lines().filter(|l| !l.starts_with(';')).filter_map(|l| Some((at(l, 'X')?, at(l, 'Y')?))).collect();
            assert!(ends.windows(2).all(|w| (w[1].0 - w[0].0).hypot(w[1].1 - w[0].1) >= 0.004), "{g}");
            assert!(ends.iter().any(|&(x, y)| (x - 40.0).abs() < 0.006 && (y - 46.0).abs() < 0.006), "{g}");
            let far = ends.iter().filter(|e| e.0 == 30.0).map(|e| e.1).fold(0.0, f64::max);
            assert!((far - 48.0).abs() < 0.006, "{far}");
        }
    }

    /// Cuts go to whole hundredths of a mm, on arcs GRBL still takes: both ends as far from the center to 0.005 mm.
    #[test]
    fn cuts_are_rounded_and_their_arcs_still_hold() {
        use crate::plan::{Job, Mv, Section};
        let mv = |x: f64, y: f64, rapid: bool| Mv { x, y, power: if rapid { 0.0 } else { 0.5 }, feed: 1200.0, rapid };
        let m = Machine { origin: crate::machine::Origin::RearLeft, arc_fitting: true, ..Default::default() };
        let send = |moves: Vec<Mv>, mode: LayerMode| {
            let layer = crate::model::Layer { mode, ..Default::default() };
            emit_grbl(&Job { sections: vec![Section { layer, moves: moves.into(), depth: 0.0, repeat: 1 }], ..Default::default() }, &m)
        };
        let at = |l: &str, k: char| -> Option<f64> { l.split_once(k)?.1.split(|c: char| c.is_ascii_uppercase()).next()?.parse().ok() };
        let mut arcs = 0;
        for n in 0..400 {
            // circles and parts of them, 0.06 to 60 mm wide, at odd places
            let (r, c) = (0.06 * 1.0175f64.powi(n), (50.0 + n as f64 * 0.0137, 60.0 + n as f64 * 0.0071));
            let sweep = if n % 3 == 0 { 1.0 } else { 0.15 + (n % 7) as f64 * 0.12 } * std::f64::consts::TAU;
            let steps = 24 + n / 4;
            let p = |i: i32| { let (s, k) = (n as f64 + sweep * i as f64 / steps as f64).sin_cos(); (c.0 + r * k, c.1 + r * s) };
            let g = send((0..=steps).map(|i| mv(p(i).0, p(i).1, i == 0)).collect(), LayerMode::Line);
            let mut cur = (0.0, 0.0);
            for l in g.lines().filter(|l| !l.starts_with(';')) {
                let (Some(x), Some(y)) = (at(l, 'X'), at(l, 'Y')) else { continue };
                if let (Some(i), Some(j)) = (at(l, 'I'), at(l, 'J')) {
                    let o = (cur.0 + i, cur.1 + j);
                    let (a, b) = (i.hypot(j), (x - o.0).hypot(y - o.1));
                    assert!((a - b).abs() < 0.005, "r {r}: {a} and {b}\n{g}");
                    assert!((a - r).abs() < 0.05 + r * 0.02, "r {r} sent as {a}\n{g}");
                    arcs += 1;
                } else if cur != (0.0, 0.0) {
                    let whole = |v: f64| (v * 100.0 - (v * 100.0).round()).abs() < 1e-6;
                    assert!(whole(x) && whole(y), "{l}");
                }
                cur = (x, y);
            }
            // it ends where it was drawn
            let q = m.to_machine(p(steps).0, p(steps).1);
            assert!((cur.0 - q.0).hypot(cur.1 - q.1) < 0.012, "{cur:?} {q:?}");
        }
        assert!(arcs > 400, "{arcs}");
        // engraving keeps its line interval
        let lines = |mode| send((1..4).flat_map(|i| [mv(10.0, 20.0 + i as f64 * 0.085, true), mv(30.0, 20.0 + i as f64 * 0.085, false)]).collect(), mode);
        assert!(lines(LayerMode::Fill).contains("20.255") && !lines(LayerMode::Line).contains("20.255"));
    }

    fn timed(pts: &[(f64, f64)], speed: f64, m: &Machine) -> f64 {
        use crate::plan::{Job, Mv, Section};
        let moves: Vec<Mv> = pts[1..].iter().map(|&(x, y)| Mv { x, y, power: 0.5, feed: speed * 60.0, rapid: false }).collect();
        let sections = vec![Section { layer: Default::default(), moves: moves.into(), depth: 0.0, repeat: 1 }];
        estimate(&Job { start: Pt::new(pts[0].0, pts[0].1), sections, ..Default::default() }, m).time_s
    }

    /// PiLight#234: a curve took three times as long in the estimate as on the laser.
    #[test]
    fn a_curve_doesnt_stop_at_every_bend() {
        let m = Machine { accel: 240.0, ..Default::default() };
        // circles 40 mm across, in lines 0.01 mm off the curve
        let n = 100;
        let ring: Vec<(f64, f64)> = (0..=n).map(|i| (i as f64 / n as f64 * std::f64::consts::TAU).sin_cos()).map(|(s, c)| (20.0 * c, 20.0 * s)).collect();
        let around = std::f64::consts::TAU * 20.0;
        let t = timed(&ring, 80.0, &m);
        assert!(t > around / 80.0 && t < around / 80.0 + 0.6, "{t}");
        // without arcs the bends hold it at √(a·r) or so, about 69 mm/s
        let lines = timed(&ring, 80.0, &Machine { arc_fitting: false, ..m.clone() });
        assert!(lines > t && lines < around / 60.0 + 0.6, "{lines} {t}");
    }

    #[test]
    fn a_corner_slows_the_head_down() {
        let m = Machine { accel: 1000.0, ..Default::default() };
        let straight = timed(&[(0.0, 0.0), (20.0, 0.0)], 50.0, &m);
        assert!((straight - move_time(20.0, 3000.0, 1000.0)).abs() < 1e-9);
        // back the way it came: a stop
        let back = timed(&[(0.0, 0.0), (20.0, 0.0), (0.0, 0.0)], 50.0, &m);
        assert!((back - 2.0 * straight).abs() < 1e-9, "{back}");
        // a right angle: nearly one (4.9 mm/s, as GRBL works it out)
        let corner = timed(&[(0.0, 0.0), (20.0, 0.0), (20.0, 20.0)], 50.0, &m);
        let v = (1000.0 * 0.01 * 0.5_f64.sqrt() / (1.0 - 0.5_f64.sqrt())).sqrt();
        assert!((v - 4.91).abs() < 0.01);
        assert!((back - corner - 2.0 * (v / 1000.0 - v * v / (2.0 * 1000.0 * 50.0))).abs() < 1e-9, "{corner}");
        // two feeds in a line: no stop between them
        use crate::plan::{Job, Mv, Section};
        let mv = |x: f64, feed: f64| Mv { x, y: 0.0, power: 0.5, feed, rapid: false };
        let sections = vec![Section { layer: Default::default(), moves: vec![mv(20.0, 3000.0), mv(40.0, 1200.0)].into(), depth: 0.0, repeat: 1 }];
        let t = estimate(&Job { sections, ..Default::default() }, &m).time_s;
        // 0 → 50 → 20 over the first, 20 → 0 over the second
        let want = 0.08 + (20.0 - 1.25 - 1.05) / 50.0 + 0.02 + (20.0 - 0.2) / 20.0;
        assert!((t - want).abs() < 1e-9, "{t} {want}");
    }

    /// The square of a laser test, from its log: X 800 and Y 240 mm/s², rows of 25 mm at 100 mm/s, 0.2 mm apart. A row
    /// took 0.407 s on the laser.
    #[test]
    fn each_axis_has_its_own_acceleration() {
        let m = Machine { accel: 240.0, axis_accel: [800.0, 240.0], ..Default::default() };
        let rows: Vec<(f64, f64)> = (0..100).flat_map(|i| {
            let (a, b, y) = if i % 2 == 0 { (0.0, 25.0, i as f64 * 0.2) } else { (25.0, 0.0, i as f64 * 0.2) };
            [(a, y), (b, y)]
        }).collect();
        let row = timed(&rows, 100.0, &m) / 100.0;
        assert!((row - 0.407).abs() < 0.02, "{row}");
        // the acceleration changed by hand: that one, on both
        let slow = timed(&rows, 100.0, &Machine { accel: 200.0, ..m.clone() });
        assert!((slow - timed(&rows, 100.0, &Machine { accel: 200.0, ..Default::default() })).abs() < 1e-9);
    }

    #[test]
    fn a_galvo_is_timed_by_its_speeds_and_delays() {
        use crate::plan::{Job, Mv, Section};
        let mv = |x: f64, y: f64, power: f64| Mv { x, y, power, feed: 60000.0, rapid: power == 0.0 };
        // a long jump, a line, a corner, a line, a short jump, a line
        let moves = vec![mv(20.0, 0.0, 0.0), mv(30.0, 0.0, 1.0), mv(30.0, 10.0, 1.0), mv(30.0, 12.0, 0.0), mv(20.0, 12.0, 1.0)];
        let job = Job { sections: vec![Section { layer: Default::default(), moves: moves.into(), depth: 0.0, repeat: 1 }], ..Default::default() };
        let mut m = Machine { motion: Motion::Galvo, ..Default::default() };
        let g = &mut m.galvo;
        (g.jump_speed, g.min_jump_delay, g.max_jump_delay, g.jump_distance_limit) = (4000.0, 200.0, 400.0, 10.0);
        (g.laser_off_delay, g.polygon_delay) = (100.0, 80.0);
        let want = [5000.0 + 400.0, 10000.0 + 80.0, 10000.0 + 100.0, 500.0 + 200.0, 10000.0 + 100.0];
        for (t, w) in move_times(&job, &m).iter().zip(want) {
            assert!((t * 1e6 - w).abs() < 1e-6, "{t} {w}");
        }
        // the acceleration doesn't come into it
        let t = estimate(&job, &m).time_s;
        m.accel = 10.0;
        assert_eq!(estimate(&job, &m).time_s, t);
    }
}

#[cfg(test)]
mod custom_field_tests {
    use super::*;
    use crate::machine::{CustomField, CustomSend};
    use crate::model::Layer;
    use crate::plan::{Job, Mv, Section};

    #[test]
    fn templates_work_out_their_values() {
        let v: std::collections::BTreeMap<String, f64> = [("fan".to_string(), 50.0), ("out".to_string(), 2.0)].into();
        assert_eq!(expand_template("M106 S{fan*2.55}", &v).unwrap(), "M106 S127.5");
        assert_eq!(expand_template("M62 P{out} ; {(out+1)*-2}", &v).unwrap(), "M62 P2 ; -6");
        assert_eq!(expand_template("G4 P0.5", &v).unwrap(), "G4 P0.5");
        assert!(expand_template("M106 S{speed}", &v).is_err());
        assert!(expand_template("M106 S{fan*}", &v).is_err());
        assert!(expand_template("M106 S{fan/0}", &v).is_err());
    }

    #[test]
    fn sent_around_each_layer() {
        let m = Machine {
            custom_fields: vec![CustomField {
                key: "fan".into(),
                default: 100.0,
                send: CustomSend { gcode_before: "M106 S{fan*2.55}\n$32=1".into(), gcode_after: "M107".into() },
            }],
            ..Default::default()
        };
        let cut = |x: f64| Mv { x, y: 0.0, power: 0.5, feed: 600.0, rapid: false };
        let a = Layer { id: "a".into(), custom: [("fan".to_string(), 40.0)].into(), ..Default::default() };
        let b = Layer { id: "b".into(), ..Default::default() };
        // layer a in two sections (passes), then layer b
        let job = Job {
            sections: vec![
                Section { layer: a.clone(), moves: vec![cut(1.0)].into(), depth: 0.0, repeat: 1 },
                Section { layer: a, moves: vec![cut(2.0)].into(), depth: 0.0, repeat: 1 },
                Section { layer: b, moves: vec![cut(3.0)].into(), depth: 0.0, repeat: 1 },
            ],
            ..Default::default()
        };
        let g = emit_gcode(&job, &m, &Dialect::grbl(&job, &m), &mut 0);
        let lines: Vec<&str> = g.lines().filter(|l| l.starts_with("M106") || l.starts_with("M107") || l.contains('$')).collect();
        assert_eq!(lines, ["M106 S102", "M107", "M106 S255", "M107"], "{g}");
    }
    /// Review finding 30: a fan's S or F must not become the next cut's power or speed on firmware that keeps it.
    #[test]
    fn a_cut_states_its_power_again_after_the_lasers_own_lines() {
        let field = |before: &str| CustomField {
            key: "fan".into(),
            default: 100.0,
            send: CustomSend { gcode_before: before.into(), gcode_after: String::new() },
            ..Default::default()
        };
        let two = |m: &Machine| {
            let sec = |id: &str, x: f64| Section {
                layer: Layer { id: id.into(), ..Default::default() },
                moves: vec![Mv { x, y: 0.0, power: 0.0, feed: 0.0, rapid: true }, Mv { x: x + 1.0, y: 0.0, power: 0.5, feed: 600.0, rapid: false }].into(),
                depth: 0.0,
                repeat: 1,
            };
            let job = Job { sections: vec![sec("a", 0.0), sec("b", 5.0)], ..Default::default() };
            let g = emit_gcode(&job, m, &Dialect::grbl(&job, m), &mut 0);
            g.lines().filter(|l| l.starts_with("G1X")).nth(1).unwrap().to_string()
        };
        let plain = two(&Machine::default());
        assert!(!plain.contains('S') && !plain.contains('F'), "unchanged values aren't repeated: {plain}");
        let fan = two(&Machine { custom_fields: vec![field("M106 S{fan*2.55} ; Full")], ..Default::default() });
        assert!(fan.contains("S500") && !fan.contains('F'), "{fan}");
        let slow = two(&Machine { custom_fields: vec![field("G1 Z1 F100")], ..Default::default() });
        assert!(slow.contains("F600") && !slow.contains('S'), "{slow}");
        let mut m = Machine::default();
        (m.gcode.air_on, m.gcode.air_off) = ("M106 S255".into(), "M106 S0".into());
        assert!(two(&m).contains("S500"));
        let mut m = Machine::default();
        m.gcode.after_rapid = "G4 P0.1 S1".into();
        assert!(two(&m).contains("S500"));
    }

    #[test]
    fn page_fields_send_at_the_start_and_end() {
        use crate::machine::PageSend;
        let vals = |v: f64| -> std::collections::BTreeMap<String, f64> { [("value".to_string(), v), ("light".to_string(), 1.0)].into() };
        let m = Machine {
            page_sends: vec![
                PageSend { key: "extras.light".into(), at: "start".into(), gcode: "M8 P{value}".into(), values: vals(1.0) },
                PageSend { key: "extras.cool".into(), at: "end".into(), gcode: "G4 P{value*2}\n$H\nM9 {nope}".into(), values: vals(3.0) },
            ],
            ..Default::default()
        };
        let job = Job { sections: vec![Section { layer: Layer::default(), moves: vec![Mv { x: 1.0, y: 0.0, power: 0.5, feed: 600.0, rapid: false }].into(), depth: 0.0, repeat: 1 }], ..Default::default() };
        let g = emit_gcode(&job, &m, &Dialect::grbl(&job, &m), &mut 0);
        let (start, setup, cut, end) = (g.find("M8 P1\n").unwrap(), g.find("G90\n").unwrap(), g.find("X1").unwrap(), g.find("G4 P6\n").unwrap());
        assert!(setup < start && start < cut && cut < end, "{g}");
        assert!(!g.contains("$H") && g.contains("; extras.cool: no field \"nope\""), "{g}");
    }
}
