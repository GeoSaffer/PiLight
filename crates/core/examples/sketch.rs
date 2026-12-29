//! Sizes and rules on shapes, asked from outside: a question per line in, its answer per line out, both JSON.
//! `npm run test-sizes` checks the page's side of it with this.
use std::io::{stdin, stdout, BufRead, Write};

fn main() {
    for line in stdin().lock().lines() {
        let Ok(line) = line else { return };
        let answer = match serde_json::from_str(&line) {
            Ok(ask) => serde_json::to_string(&pilight_core::sketch::sketch(ask)).unwrap(),
            Err(e) => format!("{{\"error\":{:?}}}", e.to_string()),
        };
        println!("{answer}");
        stdout().flush().ok();
    }
}
