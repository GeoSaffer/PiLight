//! Scanning offset: engraved rows moved along themselves by a little, so rows burned left to right and rows burned right
//! to left line up (the user, 2026-12-28). A laser fires a moment after it's told to, and belts give: the faster the
//! head goes, the further on each row lands, and since every other row runs the other way, straight edges come out
//! ragged. The laser's table (`ScanOffset`) says how far for which speed; Calibrate Laser… ▸ Scanning offset finds it.
//!
//! The rows are moved where a job leaves for the laser (`apply`), and not in the preview, which shows the design as it
//! should come out. A row moves whole, run-ups included, so the head still has all of its run-up to get up to speed.

use std::collections::VecDeque;

use serde::{Deserialize, Serialize};

use crate::machine::{Machine, Motion};
use crate::model::{Layer, LayerMode, Pt};
use crate::plan::{Job, Mv};

/// One line of the table.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ScanPoint {
    /// mm/s
    pub speed: f64,
    /// how much earlier each row starts, mm: + for a laser that fires late, − for one whose rows land too early
    pub shift: f64,
    /// the whole engraving moved along its rows, mm: + to the right (or towards the front, for rows that run front to
    /// back), whichever way each row runs
    pub initial: f64,
}

/// A laser's scanning offset (Device Settings ▸ Work Area & Motion).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ScanOffset {
    pub on: bool,
    pub points: Vec<ScanPoint>,
    /// the second tube's, on a laser with two
    pub points2: Vec<ScanPoint>,
}

/// The table's shift and initial offset at a speed. Between two lines of it: in proportion. Slower than the first or
/// faster than the last: from there by the speed, as a delay moves a row twice as far at twice the speed.
pub fn at_speed(points: &[ScanPoint], speed: f64) -> (f64, f64) {
    let mut p: Vec<ScanPoint> = points.iter().copied().filter(|p| p.speed > 0.0 && p.shift.is_finite() && p.initial.is_finite()).collect();
    p.sort_by(|a, b| a.speed.total_cmp(&b.speed));
    let (Some(first), Some(last)) = (p.first(), p.last()) else { return (0.0, 0.0) };
    if speed <= first.speed {
        return (first.shift * (speed / first.speed).max(0.0), first.initial);
    }
    if speed >= last.speed {
        return (last.shift * speed / last.speed, last.initial);
    }
    let i = p.iter().position(|q| q.speed >= speed).unwrap();
    let (a, b) = (p[i - 1], p[i]);
    let t = if b.speed > a.speed { (speed - a.speed) / (b.speed - a.speed) } else { 1.0 };
    (a.shift + (b.shift - a.shift) * t, a.initial + (b.initial - a.initial) * t)
}

/// Whether a scanning offset does anything on this laser: a head on rails that's sent its rows as moves.
pub fn takes(m: &Machine) -> bool {
    m.motion == Motion::Gantry && !crate::plasma::is_plasma(m) && !crate::blade::is_blade(m) && crate::plugin::plugin_for(m).scan_offset()
}

fn for_layer(l: &Layer, m: &Machine) -> (f64, f64) {
    let rows = match l.mode {
        LayerMode::Fill => !l.offset_fill,
        LayerMode::Image => true,
        LayerMode::Line | LayerMode::Tool | LayerMode::Inner => false,
    };
    if !rows {
        return (0.0, 0.0);
    }
    // a square of the test card has its own
    if let Some(s) = l.scan_shift {
        return (s, 0.0);
    }
    let t = &m.scan_offset;
    if !t.on {
        return (0.0, 0.0);
    }
    let second = m.option("tubes") == "2" && l.laser_source == "2";
    at_speed(if second { &t.points2 } else { &t.points }, l.speed)
}

/// Move the engraved rows of a job that's on its way to the laser.
pub fn apply(job: &mut Job, m: &Machine) {
    if !takes(m) {
        return;
    }
    for s in &mut job.sections {
        let (shift, initial) = for_layer(&s.layer, m);
        // no head is that far behind: a slip of the keyboard
        let (shift, initial) = (shift.clamp(-MOST, MOST), initial.clamp(-MOST, MOST));
        if shift.abs() > 1e-6 || initial.abs() > 1e-6 {
            s.moves.slide(Slide { shift, initial, bed: (m.bed_w, m.bed_h) });
        }
    }
}

/// The most a row is moved, mm.
pub const MOST: f64 = 5.0;

/// Rows moved along themselves: `shift` against the way each runs, `initial` the same way for all.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Slide {
    shift: f64,
    initial: f64,
    bed: (f64, f64),
}

impl Slide {
    /// `mv` as it goes to the laser, its row running along `d`.
    fn of(&self, mv: Mv, d: Pt) -> Mv {
        let along = if d.x > 1e-6 || (d.x > -1e-6 && d.y > 0.0) { 1.0 } else { -1.0 };
        let by = self.initial * along - self.shift;
        let (x, y) = (mv.x + d.x * by, mv.y + d.y * by);
        // never off the work area by this alone: the head would run into the end of its rail
        let out = |v: f64, max: f64| v < 0.0 || v > max;
        if (out(x, self.bed.0) && !out(mv.x, self.bed.0)) || (out(y, self.bed.1) && !out(mv.y, self.bed.1)) {
            return mv;
        }
        Mv { x, y, ..mv }
    }
}

/// Goes through a section's moves and slides them. A laser-off move belongs to the row it ends (a gap, a run-out) or to
/// the row it leads up to, so those are held back until the next move that burns says which way that one runs.
pub(crate) struct Slider {
    how: Slide,
    ready: VecDeque<Mv>,
    held: Vec<Mv>,
    pos: Option<Pt>,
    /// the row being burned: a point on it and the way it runs
    row: Option<(Pt, Pt)>,
}

impl Slider {
    pub fn new(how: Slide) -> Self {
        Slider { how, ready: VecDeque::new(), held: Vec::new(), pos: None, row: None }
    }
    pub fn next(&mut self, moves: &mut impl Iterator<Item = Mv>) -> Option<Mv> {
        loop {
            if let Some(mv) = self.ready.pop_front() {
                return Some(mv);
            }
            let Some(mv) = moves.next() else {
                let d = self.row.map(|r| r.1);
                let how = self.how;
                self.ready.extend(self.held.drain(..).map(|mv| d.map_or(mv, |d| how.of(mv, d))));
                return self.ready.pop_front();
            };
            self.take(mv);
        }
    }
    fn take(&mut self, mv: Mv) {
        let (to, from) = (Pt::new(mv.x, mv.y), self.pos);
        self.pos = Some(to);
        if mv.rapid || mv.power <= 0.0 {
            if let (Some((p, d)), true) = (self.row, self.held.is_empty()) {
                if ((to.x - p.x) * d.y - (to.y - p.y) * d.x).abs() < 1e-5 {
                    return self.ready.push_back(self.how.of(mv, d));
                }
            }
            return self.held.push(mv);
        }
        let len = from.map_or(0.0, |f| f.dist(to));
        let d = match (from, self.row) {
            (Some(f), _) if len > 1e-9 => Some(Pt::new((to.x - f.x) / len, (to.y - f.y) / len)),
            (_, r) => r.map(|r| r.1),
        };
        let how = self.how;
        self.ready.extend(self.held.drain(..).chain([mv]).map(|mv| d.map_or(mv, |d| how.of(mv, d))));
        self.row = d.map(|d| (to, d));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Doc, Item, Path};
    use crate::raster::ImageStore;

    fn pt(speed: f64, shift: f64) -> ScanPoint {
        ScanPoint { speed, shift, initial: 0.0 }
    }
    fn machine(points: Vec<ScanPoint>) -> Machine {
        Machine { scan_offset: ScanOffset { on: true, points, points2: vec![] }, ..Default::default() }
    }
    /// A 20 × 4 mm bar at 100, 100.
    fn bar(layer: Layer, at: f64) -> Doc {
        let pts = [(at, at), (at + 20.0, at), (at + 20.0, at + 4.0), (at, at + 4.0)].map(|(x, y)| Pt::new(x, y)).to_vec();
        let item = serde_json::from_value::<Item>(serde_json::json!({ "kind": "vector", "id": "a", "layerId": "l", "name": "", "paths": [Path::new(pts, true)] })).unwrap();
        Doc { layers: vec![Layer { id: "l".into(), ..layer }], items: vec![item], ..Default::default() }
    }
    fn fill() -> Layer {
        Layer { mode: LayerMode::Fill, interval: 0.5, speed: 200.0, overscan: 3.0, ..Default::default() }
    }
    /// What burns: (from, to).
    fn burns(job: &Job) -> Vec<(Pt, Pt)> {
        let mut pos = Pt::new(0.0, 0.0);
        let mut out = vec![];
        for mv in job.sections.iter().flat_map(|s| s.moves.iter()) {
            let to = Pt::new(mv.x, mv.y);
            if !mv.rapid && mv.power > 0.0 {
                out.push((pos, to));
            }
            pos = to;
        }
        out
    }
    fn plans(d: &Doc, m: &Machine) -> (Job, Job) {
        let s = ImageStore::default();
        (crate::plan::plan_noted(d, m, &s).unwrap().0, crate::plan::plan(d, m, &s).unwrap())
    }

    #[test]
    fn speeds_between_the_table() {
        let t = [pt(400.0, 0.15), pt(100.0, 0.05), pt(200.0, 0.1)];
        for (v, want) in [(100.0, 0.05), (150.0, 0.075), (300.0, 0.125), (400.0, 0.15), (800.0, 0.3), (50.0, 0.025)] {
            assert!((at_speed(&t, v).0 - want).abs() < 1e-9, "{v}");
        }
        assert_eq!(at_speed(&[], 100.0), (0.0, 0.0));
        assert_eq!(at_speed(&[pt(0.0, 1.0)], 100.0), (0.0, 0.0));
    }

    #[test]
    fn rows_start_early_whichever_way_they_run() {
        for angle in [0.0, 90.0, 45.0, 180.0] {
            let (plain, sent) = plans(&bar(Layer { scan_angle: angle, ..fill() }, 100.0), &machine(vec![pt(200.0, 0.2)]));
            let (a, b) = (burns(&plain), burns(&sent));
            assert_eq!(a.len(), b.len());
            let mut ways = 0;
            for ((f, t), (f2, t2)) in a.iter().zip(&b) {
                let n = f.dist(*t);
                let d = Pt::new((t.x - f.x) / n, (t.y - f.y) / n);
                ways |= if d.x + d.y * 0.5 > 0.0 { 1 } else { 2 };
                for (p, q) in [(f, f2), (t, t2)] {
                    assert!((p.x - d.x * 0.2 - q.x).abs() < 1e-9 && (p.y - d.y * 0.2 - q.y).abs() < 1e-9, "{angle}");
                }
            }
            assert_eq!(ways, 3, "both ways at {angle}");
            // nothing is added or left out, and only by the shift
            let (p, s): (Vec<_>, Vec<_>) = (plain.sections[0].moves.iter().collect(), sent.sections[0].moves.iter().collect());
            assert_eq!(p.len(), s.len());
            assert!(p.iter().zip(&s).all(|(p, s)| (Pt::new(p.x, p.y).dist(Pt::new(s.x, s.y)) - 0.2).abs() < 1e-9 && p.power == s.power && p.rapid == s.rapid));
            assert_eq!(sent.sections[0].moves.last().map(|m| m.x), s.last().map(|m| m.x));
        }
    }

    #[test]
    fn a_late_laser_comes_out_straight() {
        // a laser that fires 1 ms late, at 200 mm/s: 0.2 mm further on
        let (_, sent) = plans(&bar(fill(), 100.0), &machine(vec![pt(200.0, 0.2)]));
        for (f, t) in burns(&sent) {
            let d = (t.x - f.x).signum();
            let (l, r) = ((f.x + d * 0.2).min(t.x + d * 0.2), (f.x + d * 0.2).max(t.x + d * 0.2));
            assert!((l - 100.0).abs() < 1e-9 && (r - 120.0).abs() < 1e-9);
        }
    }

    #[test]
    fn a_row_with_gaps_moves_as_one_and_initial_moves_all() {
        let mut d = bar(fill(), 100.0);
        let mut more = bar(fill(), 100.0).items;
        if let Item::Vector(v) = &mut more[0] {
            v.paths[0].pts.iter_mut().for_each(|p| p.x += 30.0);
        }
        d.items.extend(more);
        let m = machine(vec![ScanPoint { speed: 200.0, shift: 0.2, initial: 1.0 }]);
        let (plain, sent) = plans(&d, &m);
        for ((f, t), (f2, _)) in burns(&plain).iter().zip(burns(&sent)) {
            assert!((f2.x - f.x - (1.0 - 0.2 * (t.x - f.x).signum())).abs() < 1e-9);
        }
    }

    #[test]
    fn only_engraved_rows_on_lasers_that_take_it() {
        let m = machine(vec![pt(200.0, 0.2)]);
        let same = |l: Layer, m: &Machine| {
            let (a, b) = plans(&bar(l, 100.0), m);
            burns(&a) == burns(&b)
        };
        assert!(!same(fill(), &m));
        assert!(same(Layer { mode: LayerMode::Line, ..fill() }, &m));
        assert!(same(Layer { offset_fill: true, ..fill() }, &m));
        assert!(same(fill(), &Machine { scan_offset: ScanOffset { on: false, ..m.scan_offset.clone() }, ..m.clone() }));
        assert!(same(fill(), &Machine { motion: Motion::Galvo, ..m.clone() }));
        // the X1 has a correction of its own
        assert!(same(fill(), &Machine { controller: crate::machine::Controller::Xtool, family: "xtool-v2".into(), ..m.clone() }));
        // the outline round a fill stays where it is
        let (a, b) = plans(&bar(Layer { outline: true, outline_speed: 200.0, ..fill() }, 100.0), &m);
        assert_eq!(a.sections.len(), 2);
        assert!(a.sections[1].moves.iter().zip(b.sections[1].moves.iter()).all(|(a, b)| a.x == b.x && a.y == b.y));
    }

    #[test]
    fn test_squares_and_the_second_tube_have_their_own() {
        let first = |l: Layer, m: &Machine| {
            let (a, b) = plans(&bar(l, 100.0), m);
            burns(&a)[0].0.x - burns(&b)[0].0.x
        };
        let off = Machine::default();
        assert!((first(Layer { scan_shift: Some(-0.1), ..fill() }, &off) + 0.1).abs() < 1e-9);
        let mut m = machine(vec![pt(200.0, 0.2)]);
        assert!(first(Layer { scan_shift: Some(0.0), ..fill() }, &m).abs() < 1e-9);
        m.controller = crate::machine::Controller::Ruida;
        m.options.insert("tubes".into(), "2".into());
        m.scan_offset.points2 = vec![pt(200.0, 0.4)];
        assert!((first(fill(), &m).abs() - 0.2).abs() < 1e-9);
        assert!((first(Layer { laser_source: "2".into(), ..fill() }, &m).abs() - 0.4).abs() < 1e-9);
    }

    #[test]
    fn never_past_the_end_of_the_rail() {
        let m = machine(vec![pt(200.0, 0.5)]);
        let (_, sent) = plans(&bar(Layer { overscan: 0.0, ..fill() }, 0.0), &m);
        assert!(sent.sections[0].moves.iter().all(|mv| mv.x >= 0.0 && mv.y >= 0.0));
    }

    #[test]
    fn the_preview_shows_the_design_and_the_code_has_the_shift() {
        let d = bar(fill(), 100.0);
        let store = ImageStore::default();
        let plain = crate::generate(&d, &Machine::default(), &store).unwrap();
        let out = crate::generate(&d, &machine(vec![pt(200.0, 0.2)]), &store).unwrap();
        assert_eq!(plain.preview, out.preview);
        assert_ne!(plain.gcode, out.gcode);
        // simulated as it should come out, but a test's squares as they're sent
        let m = machine(vec![pt(200.0, 0.2)]);
        let sim = |d: &Doc, m: &Machine| crate::simulated_gcode(d, m, &store).unwrap().0;
        assert_eq!(sim(&d, &m), sim(&d, &Machine::default()));
        assert_ne!(sim(&bar(Layer { scan_shift: Some(0.3), ..fill() }, 100.0), &m), sim(&d, &m));
    }

    #[test]
    fn a_picture_made_as_its_read_slides_the_same() {
        // the same moves as a list and in parts: the slide goes over the seams
        let (_, sent) = plans(&bar(fill(), 100.0), &machine(vec![pt(200.0, 0.2)]));
        let (plain, _) = plans(&bar(fill(), 100.0), &Machine::default());
        let all: Vec<Mv> = plain.sections[0].moves.iter().collect();
        let mut parts = crate::moves::Moves::default();
        for c in all.chunks(3) {
            parts.push_list(c.to_vec());
        }
        parts.slide(Slide { shift: 0.2, initial: 0.0, bed: (400.0, 400.0) });
        let (a, b): (Vec<_>, Vec<_>) = (parts.list().iter().map(|m| (m.x, m.y)).collect(), sent.sections[0].moves.iter().map(|m| (m.x, m.y)).collect());
        assert_eq!(a, b);
    }
}
