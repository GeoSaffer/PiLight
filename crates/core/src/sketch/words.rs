//! Sizes as the user types them: numbers, parameters' names and sums with them, such as `width / 2 + 3 mm`.
//! A message's own word comes after a tab, so the message can be translated: `There's no parameter “{it}”.\twidth`.
//! Lengths are in the sketch's own unit unless one is typed behind a number, and come out in mm.

use std::collections::BTreeMap;

/// What a sum comes to: `power` is 1 for a length (mm), 0 for a plain number, 2 for an area on its way to something else.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Size { pub v: f64, pub power: i32 }

struct Reader<'a> { s: &'a [char], at: usize, names: &'a BTreeMap<String, Size>, unit: f64 }

pub fn said(text: &str, it: impl std::fmt::Display) -> String { format!("{text}\t{it}") }

/// letters of any alphabet, digits and _, not starting with a digit
pub fn is_name(s: &str) -> bool {
    let mut c = s.chars();
    c.next().is_some_and(|c| c.is_alphabetic() || c == '_') && c.all(|c| c.is_alphanumeric() || c == '_') && !matches!(s, "mm" | "cm" | "in" | "pi") && call(s).is_none()
}

fn call(name: &str) -> Option<usize> {
    Some(match name { "sqrt" | "abs" | "round" | "floor" | "ceil" | "sin" | "cos" | "tan" => 1, "min" | "max" => 2, _ => return None })
}

/// The names in a sum, for renaming and for finding what depends on what
pub fn names(s: &str) -> Vec<String> {
    let mut l = vec![];
    each(s, |w, name| if name && is_name(w) { l.push(w.to_string()) });
    l
}
/// The same sum with a parameter under its new name
pub fn renamed(s: &str, from: &str, to: &str) -> String {
    let mut out = String::new();
    each(s, |w, name| out.push_str(if name && w == from { to } else { w }));
    out
}
fn each(s: &str, mut f: impl FnMut(&str, bool)) {
    let c: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < c.len() {
        let from = i;
        let name = c[i].is_alphabetic() || c[i] == '_';
        // a number takes its unit's letters separately, so 3mm is a number and a word
        while i < c.len() && if name { c[i].is_alphanumeric() || c[i] == '_' } else { !(c[i].is_alphabetic() || c[i] == '_') } { i += 1; }
        f(&c[from..i].iter().collect::<String>(), name);
    }
}

/// `length`: a plain number means so many of the sketch's units (`unit` mm each). An angle or a count stays as it is.
pub fn value(s: &str, names: &BTreeMap<String, Size>, unit: f64, length: bool) -> Result<f64, String> {
    let r = read(s, names, unit)?;
    match (length, r.power) {
        (true, 0) => Ok(r.v * unit),
        (true, 1) | (false, 0) => Ok(r.v),
        (true, _) => Err("That isn't a length.".into()),
        (false, _) => Err("That should be a plain number.".into()),
    }
}

pub fn read(s: &str, names: &BTreeMap<String, Size>, unit: f64) -> Result<Size, String> {
    let c: Vec<char> = s.chars().collect();
    let mut r = Reader { s: &c, at: 0, names, unit };
    let v = r.sum(0)?;
    r.space();
    if r.at < c.len() { return Err(said("“{it}” doesn't belong there.", c[r.at])); }
    if !v.v.is_finite() { return Err("That can't be worked out.".into()); }
    Ok(v)
}

impl Reader<'_> {
    fn space(&mut self) { while self.s.get(self.at).is_some_and(|c| c.is_whitespace()) { self.at += 1; } }
    fn next(&mut self, of: &str) -> Option<char> {
        self.space();
        let c = *self.s.get(self.at)?;
        if of.contains(c) { self.at += 1; Some(c) } else { None }
    }
    fn sum(&mut self, deep: usize) -> Result<Size, String> {
        if deep > 40 { return Err("That's too long.".into()); }
        let mut a = self.product(deep)?;
        while let Some(op) = self.next("+-−") {
            let b = self.product(deep)?;
            let (l, b) = self.alike(a, b)?;
            a = l;
            a.v += if op == '+' { b.v } else { -b.v };
        }
        Ok(a)
    }
    /// Two that go together: in `3 mm + 2`, the 2 is a length too
    fn alike(&self, a: Size, b: Size) -> Result<(Size, Size), String> {
        let long = |s: Size| Size { v: s.v * self.unit, power: 1 };
        match (a.power, b.power) {
            (x, y) if x == y => Ok((a, b)),
            (0, 1) => Ok((long(a), b)),
            (1, 0) => Ok((a, long(b))),
            _ => Err("Those two don't go together.".into()),
        }
    }
    fn product(&mut self, deep: usize) -> Result<Size, String> {
        let mut a = self.sign(deep)?;
        while let Some(op) = self.next("*/×÷") {
            let b = self.sign(deep)?;
            if "*×".contains(op) { a = Size { v: a.v * b.v, power: a.power + b.power }; continue; }
            if b.v == 0.0 { return Err("That divides by zero.".into()); }
            a = Size { v: a.v / b.v, power: a.power - b.power };
        }
        Ok(a)
    }
    fn sign(&mut self, deep: usize) -> Result<Size, String> {
        if deep > 40 { return Err("That's too long.".into()); }
        if self.next("-−").is_some() { let a = self.sign(deep + 1)?; return Ok(Size { v: -a.v, ..a }); }
        if self.next("+").is_some() { return self.sign(deep + 1); }
        self.one(deep)
    }
    fn word(&mut self) -> String {
        self.space();
        let from = self.at;
        while self.s.get(self.at).is_some_and(|c| c.is_alphanumeric() || *c == '_') { self.at += 1; }
        self.s[from..self.at].iter().collect()
    }
    fn one(&mut self, deep: usize) -> Result<Size, String> {
        if self.next("(").is_some() {
            let v = self.sum(deep + 1)?;
            return if self.next(")").is_some() { Ok(v) } else { Err("A bracket isn't closed.".into()) };
        }
        self.space();
        let Some(&c) = self.s.get(self.at) else { return Err("Something is missing at the end.".into()) };
        if c.is_ascii_digit() || c == '.' || c == ',' {
            let from = self.at;
            while self.s.get(self.at).is_some_and(|c| c.is_ascii_digit() || *c == '.' || *c == ',') { self.at += 1; }
            let text: String = self.s[from..self.at].iter().map(|c| if *c == ',' { '.' } else { *c }).collect();
            let v: f64 = text.parse().map_err(|_| said("“{it}” isn't a number.", &text))?;
            let after = self.at;
            let unit = match self.word().as_str() { "mm" => 1.0, "cm" => 10.0, "in" => 25.4, "" => 0.0, w => return Err(said("“{it}” isn't a unit.", w)) };
            if unit == 0.0 {
                self.at = after;
                if self.next("\"″").is_some() { return Ok(Size { v: v * 25.4, power: 1 }); }
                return Ok(Size { v, power: 0 });
            }
            return Ok(Size { v: v * unit, power: 1 });
        }
        if !(c.is_alphabetic() || c == '_') { return Err(said("“{it}” doesn't belong there.", c)); }
        let w = self.word();
        if w == "pi" { return Ok(Size { v: std::f64::consts::PI, power: 0 }); }
        let Some(n) = call(&w) else { return self.names.get(&w).copied().ok_or_else(|| said("There's no parameter “{it}”.", &w)) };
        if self.next("(").is_none() { return Err(said("{it} needs brackets.", &w)); }
        let a = self.sum(deep + 1)?;
        let mut l = vec![a];
        while self.next(";").is_some() { l.push(self.sum(deep + 1)?); }
        if self.next(")").is_none() { return Err("A bracket isn't closed.".into()); }
        if l.len() != n { return Err(if n == 1 { said("{it} takes one number.", &w) } else { said("{it} takes two, with a ; between them.", &w) }); }
        if n == 2 {
            let (a, b) = self.alike(l[0], l[1])?;
            return Ok(Size { v: if w == "min" { a.v.min(b.v) } else { a.v.max(b.v) }, ..a });
        }
        Ok(match w.as_str() {
            "sqrt" if a.v < 0.0 || a.power % 2 != 0 => return Err("That has no square root.".into()),
            "sqrt" => Size { v: a.v.sqrt(), power: a.power / 2 },
            "abs" => Size { v: a.v.abs(), ..a },
            "round" => Size { v: a.v.round(), ..a },
            "floor" => Size { v: a.v.floor(), ..a },
            "ceil" => Size { v: a.v.ceil(), ..a },
            _ if a.power != 0 => return Err(said("{it} takes an angle.", &w)),
            "sin" => Size { v: a.v.to_radians().sin(), ..a },
            "cos" => Size { v: a.v.to_radians().cos(), ..a },
            _ => Size { v: a.v.to_radians().tan(), ..a },
        })
    }
}
