use super::*;

fn rule(kind: Kind, on: &[(usize, char, usize)], size: &str) -> Rule { Rule { kind, on: on.iter().map(|o| On(o.0, o.1, o.2)).collect(), size: (!size.is_empty()).then(|| size.into()), v: 0.0, turn: None, way: 0.0, cove: false } }
fn shape(pts: &[(f64, f64)]) -> Shape { Shape { parts: vec![Part { pts: pts.iter().map(|p| [p.0, p.1]).collect(), closed: pts.len() > 2, r: None }], whole: false, locked: false, held: false, resized: false, pin: 0 } }
fn plate(x: f64, y: f64, w: f64, h: f64) -> Shape { shape(&[(x, y), (x + w, y), (x + w, y + h), (x, y + h)]) }
fn hole(x: f64, y: f64, r: f64) -> Shape { let mut s = shape(&[(x, y)]); s.parts[0].r = Some(r); s }
fn square(n: usize) -> Vec<Rule> { (0..3).map(|i| rule(Kind::Perpendicular, &[(n, 'l', i), (n, 'l', i + 1)], "")).collect() }
fn param(name: &str, value: &str) -> Param { Param { name: name.into(), value: value.into() } }
fn near(a: f64, b: f64) -> bool { (a - b).abs() < 1e-4 }
struct Desk { ask: Ask }
impl Desk {
    fn new(shapes: Vec<Shape>, rules: Vec<Rule>) -> Desk { Desk { ask: Ask { unit: 1.0, params: vec![], was: None, shapes, rules, changed: None, new: false } } }
    fn go(&mut self) -> Result<(), String> {
        let a = sketch(self.ask.clone());
        self.ask.changed = None; self.ask.new = false; self.ask.was = None;
        if let Some(t) = a.trouble { return Err(format!("{t} {:?}", a.against)); }
        self.ask.shapes = a.shapes; self.ask.params = a.params;
        for s in &mut self.ask.shapes { s.held = false; s.resized = false; s.pin = 0; }
        for (r, b) in self.ask.rules.iter_mut().zip(a.rules) { r.size = b.size; r.v = b.v; }
        Ok(())
    }
    fn add(&mut self, r: Rule) -> Result<(), String> { self.ask.rules.push(r); self.ask.changed = Some(self.ask.rules.len() - 1); self.ask.new = true; let ok = self.go(); if ok.is_err() { self.ask.rules.pop(); } ok }
    fn size(&mut self, i: usize, size: &str) -> Result<(), String> { let was = self.ask.rules[i].size.replace(size.into()); self.ask.changed = Some(i); let ok = self.go(); if ok.is_err() { self.ask.rules[i].size = was; } ok }
    fn params(&mut self, l: Vec<Param>) -> Result<(), String> { let was = std::mem::replace(&mut self.ask.params, l); self.ask.was = Some(was.clone()); let ok = self.go(); if ok.is_err() { self.ask.params = was; } ok }
    fn at(&self, s: usize, p: usize) -> (f64, f64) { let q = self.ask.shapes[s].parts[0].pts[p]; (q[0], q[1]) }
    fn is(&self, s: usize, l: &[(f64, f64)]) { for (i, p) in l.iter().enumerate() { let q = self.at(s, i); assert!(near(p.0, q.0) && near(p.1, q.1), "{s}: {:?}, not {l:?}", self.ask.shapes[s].parts[0].pts); } }
}
fn corners(x: f64, y: f64, w: f64, h: f64) -> [(f64, f64); 4] { [(x, y), (x + w, y), (x + w, y + h), (x, y + h)] }

#[test]
fn sums() {
    let n = BTreeMap::from([("width".to_string(), Size { v: 40.0, power: 0 }), ("t".to_string(), Size { v: 3.0, power: 1 })]);
    let mm = |s: &str| words::value(s, &n, 1.0, true);
    for (s, v) in [("width / 2 + 3", 23.0), ("-(2-5)*4", 12.0), ("1in", 25.4), ("1,5", 1.5), ("t+2", 5.0), ("2*t", 6.0), ("max(width; 50)", 50.0), ("sqrt(t*t)", 3.0), ("sin(30)*10", 5.0), ("width÷4", 10.0)] { assert!(near(mm(s).unwrap(), v), "{s} {:?}", mm(s)); }
    for s in ["", "4 4", "height", "(3", "3/0", "3+", "t*t", "3 kg", "min(3)", "sin 3", "1.2.3", "$", "1/2\""] { assert!(mm(s).is_err(), "{s}"); }
    // in a project in inches, a plain number is inches, also beside a length
    assert!(near(words::value("2", &n, 25.4, true).unwrap(), 50.8) && near(words::value("t + 1", &n, 25.4, true).unwrap(), 28.4));
    assert_eq!(words::renamed("width+width2/3mm", "width", "b"), "b+width2/3mm");
    assert!(words::is_name("größe_1") && !words::is_name("1a") && !words::is_name("mm") && !words::is_name("sin") && !words::is_name("a b"));
    assert!(mm(&"(".repeat(5000)).is_err() && mm(&"-".repeat(5000)).is_err());
}

#[test]
fn a_plate_follows_its_parameters() {
    let mut d = Desk::new(vec![plate(10.0, 20.0, 70.0, 30.0)], square(0));
    d.params(vec![param("width", "80"), param("height", "width / 2")]).unwrap();
    d.add(rule(Kind::Length, &[(0, 'l', 0)], "width")).unwrap();
    d.add(rule(Kind::Length, &[(0, 'l', 1)], "height")).unwrap();
    // the first corner stays where it is, and it stays level
    d.is(0, &corners(10.0, 20.0, 80.0, 40.0));
    d.params(vec![param("width", "200"), param("height", "width / 2")]).unwrap();
    d.is(0, &corners(10.0, 20.0, 200.0, 100.0));
    // renamed: everywhere. Removed: the number stays
    d.params(vec![param("wide", "200"), param("height", "wide / 2")]).unwrap();
    assert!(d.ask.rules[3].size.as_deref() == Some("wide"));
    d.params(vec![param("height", "wide / 2")]).unwrap();
    assert!(d.ask.rules[3].size.as_deref() == Some("200") && d.ask.params[0].value == "100", "{:?}", d.ask.params);
    // what can't be is refused, and nothing changes
    for l in [vec![param("height", "height")], vec![param("a", "b"), param("b", "a")], vec![param("a", "1"), param("a", "2")], vec![param("3x", "1")], vec![param("height", "0")]] { assert!(d.params(l).is_err()); }
    d.is(0, &corners(10.0, 20.0, 200.0, 100.0));
    // pasted where there's no such parameter
    d.ask.params.clear();
    d.go().unwrap();
    assert_eq!(d.ask.rules[4].size.as_deref(), Some("100"));
}

#[test]
fn rules_that_dont_go_together_are_named() {
    let mut d = Desk::new(vec![plate(0.0, 0.0, 80.0, 40.0)], square(0));
    d.add(rule(Kind::Length, &[(0, 'l', 0)], "80")).unwrap();
    assert!(d.add(rule(Kind::Length, &[(0, 'l', 2)], "80")).unwrap_err().contains("already follows"));
    assert_eq!(d.add(rule(Kind::Length, &[(0, 'l', 2)], "90")).unwrap_err(), "That doesn't go with the rules shown in red. [1, 2, 3]");
    assert!(d.add(rule(Kind::Parallel, &[(0, 'l', 0), (0, 'l', 1)], "")).is_err());
    for r in [rule(Kind::Tangent, &[(0, 'l', 0), (0, 'l', 1)], ""), rule(Kind::Length, &[(0, 'l', 9)], "3"), rule(Kind::Length, &[(3, 'l', 0)], "3"), rule(Kind::Equal, &[(0, 'l', 0), (0, 'l', 0)], "")] { assert!(d.add(r).unwrap_err().contains("doesn't fit")); }
    assert!(d.add(rule(Kind::Length, &[(0, 'l', 1)], "0")).is_err());
}

#[test]
fn a_hole_stays_in_the_middle_of_another_shape() {
    let mut d = Desk::new(vec![plate(0.0, 0.0, 80.0, 40.0), hole(100.0, 7.0, 3.0)], square(0));
    d.add(rule(Kind::Middle, &[(1, 'c', 0), (0, 's', 0)], "")).unwrap();
    d.is(1, &[(40.0, 20.0)]);
    d.is(0, &corners(0.0, 0.0, 80.0, 40.0));
    d.add(rule(Kind::Length, &[(0, 'l', 0)], "100")).unwrap();
    d.is(0, &corners(0.0, 0.0, 100.0, 40.0));
    d.is(1, &[(50.0, 20.0)]);
    // moved: the other one goes along
    d.ask.shapes[1].parts[0].pts[0] = [60.0, 30.0];
    d.ask.shapes[1].held = true;
    d.go().unwrap();
    d.is(0, &corners(10.0, 10.0, 100.0, 40.0));
    d.add(rule(Kind::Diameter, &[(1, 'c', 0)], "8")).unwrap();
    assert!(near(d.ask.shapes[1].parts[0].r.unwrap(), 4.0));
    // a locked one stays, whatever is typed
    d.ask.shapes[0].locked = true;
    d.ask.shapes[1].parts[0].pts[0] = [0.0, 0.0];
    d.ask.shapes[1].held = true;
    d.go().unwrap();
    d.is(1, &[(60.0, 30.0)]);
}

#[test]
fn distances_move_the_smaller_shape() {
    let mut d = Desk::new(vec![plate(0.0, 0.0, 80.0, 40.0), hole(15.0, 12.0, 3.0), hole(60.0, 12.0, 4.0)], square(0));
    d.add(rule(Kind::Apart, &[(1, 'c', 0), (0, 'l', 3)], "10")).unwrap();
    d.add(rule(Kind::Apart, &[(1, 'c', 0), (0, 'l', 0)], "9")).unwrap();
    d.is(1, &[(10.0, 9.0)]);
    d.add(rule(Kind::Equal, &[(1, 'c', 0), (2, 'c', 0)], "")).unwrap();
    assert!(near(d.ask.shapes[1].parts[0].r.unwrap(), d.ask.shapes[2].parts[0].r.unwrap()));
    d.add(rule(Kind::Horizontal, &[(1, 'c', 0), (2, 'c', 0)], "")).unwrap();
    d.add(rule(Kind::Length, &[(1, 'c', 0), (2, 'c', 0)], "55")).unwrap();
    d.is(2, &[(65.0, 9.0)]);
    d.is(0, &corners(0.0, 0.0, 80.0, 40.0));
    // made wider: the holes keep their distances
    d.add(rule(Kind::Length, &[(0, 'l', 0)], "120")).unwrap();
    d.is(1, &[(10.0, 9.0)]);
}

#[test]
fn scaling_keeps_what_a_parameter_sets() {
    let mut d = Desk::new(vec![plate(10.0, 10.0, 80.0, 40.0)], square(0));
    d.params(vec![param("width", "80")]).unwrap();
    d.add(rule(Kind::Length, &[(0, 'l', 0)], "width")).unwrap();
    d.add(rule(Kind::Length, &[(0, 'l', 1)], "40")).unwrap();
    // dragged by its top left corner: the opposite one stays
    d.ask.shapes[0] = Shape { held: true, resized: true, pin: 2, ..plate(-30.0, -10.0, 120.0, 60.0) };
    d.go().unwrap();
    d.is(0, &corners(10.0, -10.0, 80.0, 60.0));
    assert_eq!(d.ask.rules[4].size.as_deref(), Some("60"));
    // slanted by a skew: square again
    d.ask.shapes[0] = Shape { held: true, resized: true, ..shape(&[(10.0, 0.0), (90.0, 0.0), (110.0, 60.0), (30.0, 60.0)]) };
    d.go().unwrap();
    d.is(0, &[(10.0, 0.0), (90.0, 0.0)]);
}

#[test]
fn whole_shapes_keep_their_form() {
    let star: Vec<(f64, f64)> = (0..10).map(|i| { let (a, r) = (i as f64 * PI / 5.0, if i % 2 == 0 { 10.0 } else { 4.0 }); (50.0 + r * a.sin(), 50.0 - r * a.cos()) }).collect();
    let far = |d: &Desk, i: usize, j: usize| { let (a, b) = (d.at(1, i), d.at(1, j)); (a.0 - b.0).hypot(a.1 - b.1) };
    let mut d = Desk::new(vec![plate(0.0, 0.0, 200.0, 100.0), Shape { whole: true, ..shape(&star) }], square(0));
    let (a, b) = (far(&d, 0, 5), far(&d, 0, 1));
    d.add(rule(Kind::Middle, &[(1, 's', 0), (0, 's', 0)], "")).unwrap();
    assert!(near(far(&d, 0, 5), a) && near(d.at(1, 0).0, 100.0));
    // a size makes it bigger as a whole
    d.add(rule(Kind::Length, &[(1, 'l', 0)], "20")).unwrap();
    assert!(near(far(&d, 0, 1), 20.0) && near(far(&d, 0, 5) / a, 20.0 / b), "{} {}", far(&d, 0, 1), far(&d, 0, 5) / a);
    // and a direction turns it
    d.add(rule(Kind::Parallel, &[(1, 'l', 0), (0, 'l', 0)], "")).unwrap();
    assert!(near(d.at(1, 0).1, d.at(1, 1).1) && near(far(&d, 0, 1), 20.0) && near(far(&d, 0, 5) / a, 20.0 / b));
    d.is(0, &corners(0.0, 0.0, 200.0, 100.0));
}

#[test]
fn turning_comes_before_changing() {
    let turned = |deg: f64| -> Vec<(f64, f64)> { let (s, c) = deg.to_radians().sin_cos(); corners(-20.0, -10.0, 40.0, 20.0).iter().map(|p| (50.0 + p.0 * c - p.1 * s, 150.0 + p.0 * s + p.1 * c)).collect() };
    let mut d = Desk::new(vec![plate(0.0, 0.0, 200.0, 100.0), shape(&turned(20.0))], [square(0), square(1)].concat());
    d.add(rule(Kind::Parallel, &[(1, 'l', 0), (0, 'l', 0)], "")).unwrap();
    d.is(1, &corners(30.0, 140.0, 40.0, 20.0));
    // side by side at a distance
    d.add(rule(Kind::Apart, &[(1, 'l', 0), (0, 'l', 2)], "15")).unwrap_err();
    d.add(rule(Kind::Apart, &[(1, 'p', 0), (0, 'l', 2)], "15")).unwrap();
    d.is(1, &corners(30.0, 115.0, 40.0, 20.0));
    // a line on its own becomes level without getting longer
    let mut d = Desk::new(vec![shape(&[(0.0, 0.0), (30.0, 40.0)])], vec![]);
    d.add(rule(Kind::Horizontal, &[(0, 'l', 0)], "")).unwrap();
    d.is(0, &[(-10.0, 20.0), (40.0, 20.0)]);
    d.add(rule(Kind::Length, &[(0, 'l', 0)], "80")).unwrap();
    d.is(0, &[(-10.0, 20.0), (70.0, 20.0)]);
}

#[test]
fn angles_tangents_and_mirrors() {
    let mut d = Desk::new(vec![shape(&[(0.0, 100.0), (50.0, 103.0)]), shape(&[(0.0, 100.0), (30.0, 140.0)]), hole(40.0, 170.0, 9.0), hole(20.0, 50.0, 4.0)], vec![]);
    d.add(rule(Kind::Middle, &[(0, 'p', 0), (1, 'p', 0)], "")).unwrap();
    d.add(rule(Kind::Angle, &[(0, 'l', 0), (1, 'l', 0)], "30")).unwrap();
    for a in ["150", "90", "12"] {
        d.size(1, a).unwrap();
        let go = |s: usize| { let (a, b) = (d.at(s, 0), d.at(s, 1)); (b.0 - a.0, b.1 - a.1) };
        let (u, v) = (go(0), go(1));
        assert!(near((u.0 * v.1 - u.1 * v.0).abs().atan2(u.0 * v.0 + u.1 * v.1).to_degrees(), a.parse().unwrap()) && near(v.0.hypot(v.1), 50.0), "{a} {u:?} {v:?}");
    }
    d.add(rule(Kind::Tangent, &[(2, 'c', 0), (0, 'l', 0)], "")).unwrap();
    assert!(near(d.ask.shapes[2].parts[0].r.unwrap(), 9.0));
    d.add(rule(Kind::Tangent, &[(3, 'c', 0), (2, 'c', 0)], "")).unwrap();
    let (a, b) = (d.at(2, 0), d.at(3, 0));
    assert!(near((a.0 - b.0).hypot(a.1 - b.1), 13.0));
    let mut d = Desk::new(vec![shape(&[(50.0, 0.0), (50.0, 100.0)]), hole(20.0, 30.0, 5.0), hole(70.0, 44.0, 5.0)], vec![]);
    d.add(rule(Kind::Symmetric, &[(2, 'c', 0), (1, 'c', 0), (0, 'l', 0)], "")).unwrap();
    let (a, b) = (d.at(1, 0), d.at(2, 0));
    assert!(near((a.0 + b.0) / 2.0, 50.0) && near(a.1, b.1) && near(d.at(0, 0).0, 50.0), "{a:?} {b:?}");
}

#[test]
fn corners_have_to_fit() {
    let mut d = Desk::new(vec![plate(0.0, 0.0, 80.0, 40.0)], square(0));
    d.add(rule(Kind::Length, &[(0, 'l', 1)], "40")).unwrap();
    let all: Vec<_> = (0..4).map(|i| (0, 'p', i)).collect();
    d.add(rule(Kind::Round, &all, "10")).unwrap();
    assert!(d.size(4, "21").unwrap_err().contains("too round"));
    assert!(d.size(3, "19").unwrap_err().contains("too round"));
    d.size(3, "20").unwrap();
    d.is(0, &corners(0.0, 0.0, 80.0, 20.0));
}

/// Many plates and holes with random sizes: every rule is met, nothing turns, and quickly
#[test]
fn many_sizes() {
    let mut seed = 7u64;
    let mut any = |a: f64, b: f64| { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); a + (b - a) * ((seed >> 33) as f64 / (1u64 << 31) as f64) };
    for _ in 0..40 {
        let mut shapes = vec![plate(0.0, 0.0, any(20.0, 200.0), any(20.0, 200.0))];
        let mut rules = square(0);
        rules.push(rule(Kind::Length, &[(0, 'l', 0)], "50"));
        rules.push(rule(Kind::Length, &[(0, 'l', 1)], "50"));
        for i in 1..13 {
            shapes.push(hole(any(1.0, 19.0), any(1.0, 19.0), any(1.0, 3.0)));
            rules.push(rule(Kind::Apart, &[(i, 'c', 0), (0, 'l', 3)], &shown(any(3.0, 47.0))));
            rules.push(rule(Kind::Apart, &[(i, 'c', 0), (0, 'l', 0)], &shown(any(3.0, 47.0))));
            rules.push(rule(Kind::Diameter, &[(i, 'c', 0)], "3"));
        }
        let mut d = Desk::new(shapes, rules);
        d.go().unwrap();
        let (a, b) = (any(20.0, 400.0), any(20.0, 400.0));
        d.size(3, &format!("{a}")).unwrap();
        d.size(4, &format!("{b}")).unwrap();
        d.is(0, &corners(0.0, 0.0, a, b));
    }
}
