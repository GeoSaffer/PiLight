//! Menu icons: the same shapes the toolbars use (src/lib/icons.json, keyed by
//! menu command id), drawn into small bitmaps for the native menus. Menus
//! can't recolor an image, so icons are drawn light or dark to match the
//! system appearance and the menus are rebuilt when it changes.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

#[derive(serde::Deserialize)]
struct Spec {
    d: Option<String>,
    fill: Option<String>,
    dash: Option<String>,
    /// drawn markup (several shapes, own fills) in place of d / fill / dash
    svg: Option<String>,
    /// the view box's size (default 24)
    #[serde(rename = "box")]
    size: Option<f32>,
    /// line width (default 1.6)
    w: Option<f32>,
}

/// Icons from the icon set in use (Preferences ▸ Icons): id → a whole SVG file, `currentColor` for the text color.
static CUSTOM: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
/// Plugins' icons (`set_plugin_menu`): command id → a whole SVG file, as the interface cleaned it (plugins/icon.ts).
pub static PLUGINS: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
/// PiLight's own icons' line weight: 1 = as drawn (Thin, Regular, Bold in Preferences).
static WEIGHT: Mutex<f32> = Mutex::new(1.0);

/// An installed plugin has an update: the Plugins… icon then has a dot.
pub static PLUGIN_UPDATES: AtomicBool = AtomicBool::new(false);

/// The icon set and line weight in use; true if they changed (the menus then need building again).
pub fn set_custom(icons: HashMap<String, String>, weight: f32) -> bool {
    let weight = weight.clamp(0.3, 3.0);
    let mut c = CUSTOM.lock().unwrap();
    let mut w = WEIGHT.lock().unwrap();
    let changed = c.as_ref() != Some(&icons) || *w != weight;
    *c = Some(icons);
    *w = weight;
    changed
}

/// Line widths in drawn markup, times `k`.
fn scale_widths(svg: &str, k: f32) -> String {
    if k == 1.0 {
        return svg.to_string();
    }
    let mut out = String::new();
    let mut rest = svg;
    while let Some(i) = rest.find("stroke-width=\"") {
        let (a, b) = rest.split_at(i + 14);
        out += a;
        let end = b.find('"').unwrap_or(0);
        match b[..end].parse::<f32>() {
            Ok(v) => out += &format!("{}", v * k),
            Err(_) => out += &b[..end],
        }
        rest = &b[end..];
    }
    out + rest
}

fn specs() -> &'static HashMap<String, Spec> {
    static S: OnceLock<HashMap<String, Spec>> = OnceLock::new();
    S.get_or_init(|| serde_json::from_str(include_str!("../../src/lib/icons.json")).unwrap_or_default())
}

/// Dark menus (light icons); updated from the window's theme.
pub static DARK: AtomicBool = AtomicBool::new(true);
pub fn dark() -> bool {
    DARK.load(Ordering::Relaxed)
}

/// Straight (not premultiplied) RGBA, `px` × `px`, or None if `id` has no icon.
pub fn rgba(id: &str, dark: bool, px: u32) -> Option<(Vec<u8>, u32, u32)> {
    let col = if dark { "#e6e6e6" } else { "#2a2a2a" };
    let of = |from: &Mutex<Option<HashMap<String, String>>>| from.lock().unwrap().as_ref().and_then(|m| m.get(id).cloned());
    let custom = if id.starts_with("plugin:") { of(&PLUGINS) } else { of(&CUSTOM) };
    let svg = match custom {
        Some(file) => file.replace("currentColor", col),
        None => {
            let s = specs().get(id)?;
            let size = s.size.unwrap_or(24.0);
            let w = s.w.unwrap_or(1.6) * *WEIGHT.lock().unwrap();
            let stroke = |d: &str, extra: &str| {
                format!(r#"<path d="{d}" fill="none" stroke="{col}" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round" {extra}/>"#)
            };
            let mut body = String::new();
            if let Some(d) = &s.d {
                body += &stroke(d, "");
            }
            if let Some(d) = &s.dash {
                body += &stroke(d, r#"stroke-dasharray="2 2.5""#);
            }
            if let Some(f) = &s.fill {
                body += &format!(r#"<path d="{f}" fill="{col}"/>"#);
            }
            if let Some(m) = &s.svg {
                // the panel color a few icons fill with means nothing in a menu
                body += &scale_widths(m, *WEIGHT.lock().unwrap()).replace("currentColor", col).replace("var(--panel)", "none");
            }
            format!(
                r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" fill="none" stroke="{col}" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round">{body}</svg>"#
            )
        }
    };
    let mut icon = draw(&svg, px)?;
    if id == "tools.plugins" && PLUGIN_UPDATES.load(Ordering::Relaxed) {
        dot(&mut icon.0, px);
    }
    Some(icon)
}

/// An orange dot at the top right of an icon, with a clear ring round it, so it stands out on any icon set.
fn dot(rgba: &mut [u8], px: u32) {
    let (r, ring) = (px as f32 * 0.19, px as f32 * 0.07);
    let (cx, cy) = (px as f32 - r, r);
    for (i, p) in rgba.chunks_mut(4).enumerate() {
        let (x, y) = ((i as u32 % px) as f32 + 0.5, (i as u32 / px) as f32 + 0.5);
        let d = ((x - cx).powi(2) + (y - cy).powi(2)).sqrt();
        let inside = (r - d + 0.5).clamp(0.0, 1.0); // soft edge
        if inside > 0.0 {
            p.copy_from_slice(&[0xf5, 0x8a, 0x1f, (inside * 255.0) as u8]);
        } else if d < r + ring {
            p[3] = 0;
        }
    }
}

/// An SVG file as straight RGBA, `px` × `px`.
fn draw(svg: &str, px: u32) -> Option<(Vec<u8>, u32, u32)> {
    let tree = resvg::usvg::Tree::from_str(svg, &resvg::usvg::Options::default()).ok()?;
    // fitted into the square, kept in proportion and centered
    let sz = tree.size();
    let k = (px as f32 / sz.width()).min(px as f32 / sz.height());
    let ts = resvg::tiny_skia::Transform::from_row(k, 0.0, 0.0, k, (px as f32 - sz.width() * k) / 2.0, (px as f32 - sz.height() * k) / 2.0);
    let mut pm = resvg::tiny_skia::Pixmap::new(px, px)?;
    resvg::render(&tree, ts, &mut pm.as_mut());
    let mut data = pm.take();
    for p in data.chunks_mut(4) {
        let a = p[3] as u32;
        if a > 0 && a < 255 {
            for c in &mut p[..3] {
                *c = ((*c as u32 * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }
    Some((data, px, px))
}

/// A language's flag for the 🌐 menu, by the language's code: drawn here, since Windows has no flag emoji.
/// 24 × 16 in a 24 × 24 box. None for a language without one: its row then has a tick of its own.
fn flag_svg(code: &str) -> Option<String> {
    // three stripes: across, or side by side
    let across = |a: &str, b: &str, c: &str| {
        format!(r#"<path fill="{a}" d="M0 4h24v5.34H0z"/><path fill="{b}" d="M0 9.33h24v5.34H0z"/><path fill="{c}" d="M0 14.67h24V20H0z"/>"#)
    };
    let beside = |a: &str, b: &str, c: &str| {
        format!(r#"<path fill="{a}" d="M0 4h8v16H0z"/><path fill="{b}" d="M8 4h8v16H8z"/><path fill="{c}" d="M16 4h8v16h-8z"/>"#)
    };
    let art = match code {
        "en" => concat!(
            r##"<path fill="#012169" d="M0 4h24v16H0z"/>"##,
            r##"<path stroke="#fff" stroke-width="3.2" d="M0 4l24 16M24 4L0 20"/><path stroke="#c8102e" stroke-width="1.2" d="M0 4l24 16M24 4L0 20"/>"##,
            r##"<path stroke="#fff" stroke-width="5.4" d="M12 4v16M0 12h24"/><path stroke="#c8102e" stroke-width="3.2" d="M12 4v16M0 12h24"/>"##
        )
        .to_string(),
        "cs" => r##"<path fill="#fff" d="M0 4h24v8H0z"/><path fill="#d7141a" d="M0 12h24v8H0z"/><path fill="#11457e" d="M0 4l12 8-12 8z"/>"##.to_string(),
        "da" => r##"<path fill="#c8102e" d="M0 4h24v16H0z"/><path stroke="#fff" stroke-width="2.6" d="M8.8 4v16M0 12h24"/>"##.to_string(),
        "de" => across("#000", "#d00", "#ffce00"),
        "es" => r##"<path fill="#aa151b" d="M0 4h24v16H0z"/><path fill="#f1bf00" d="M0 8h24v8H0z"/>"##.to_string(),
        "fi" => r##"<path fill="#fff" d="M0 4h24v16H0z"/><path stroke="#002f6c" stroke-width="4.4" d="M8.7 4v16M0 12h24"/>"##.to_string(),
        "fr" => beside("#002654", "#fff", "#ce1126"),
        "he" => concat!(
            r##"<path fill="#fff" d="M0 4h24v16H0z"/><path fill="#0038b8" d="M0 5.5h24V8H0zM0 16h24v2.5H0z"/>"##,
            r##"<path fill="none" stroke="#0038b8" stroke-width=".7" d="M12 8.9l2.69 4.65H9.31zM12 15.1l-2.69-4.65h5.38z"/>"##
        )
        .to_string(),
        "it" => beside("#009246", "#fff", "#ce2b37"),
        "ru" => across("#fff", "#0039a6", "#d52b1e"),
        "sv" => r##"<path fill="#006aa7" d="M0 4h24v16H0z"/><path stroke="#fecc02" stroke-width="3.2" d="M9 4v16M0 12h24"/>"##.to_string(),
        "uk" => r##"<path fill="#0057b7" d="M0 4h24v8H0z"/><path fill="#ffd700" d="M0 12h24v8H0z"/>"##.to_string(),
        "zh-CN" => r##"<rect y="4" width="24" height="16" fill="#de2910"/><polygon fill="#ffde00" points="5.00,5.40 5.67,7.47 7.85,7.47 6.09,8.75 6.76,10.83 5.00,9.55 3.24,10.83 3.91,8.75 2.15,7.47 4.33,7.47"/><polygon fill="#ffde00" points="10.38,4.57 10.35,5.37 11.10,5.64 10.33,5.86 10.30,6.66 9.86,5.99 9.09,6.22 9.58,5.59 9.13,4.92 9.88,5.20"/><polygon fill="#ffde00" points="11.81,6.52 12.18,7.22 12.97,7.08 12.42,7.66 12.79,8.36 12.07,8.01 11.52,8.59 11.63,7.80 10.91,7.45 11.70,7.31"/><polygon fill="#ffde00" points="12.19,9.32 12.30,10.11 13.09,10.25 12.37,10.60 12.48,11.39 11.93,10.81 11.21,11.16 11.58,10.46 11.03,9.88 11.82,10.02"/><polygon fill="#ffde00" points="9.62,11.37 10.12,12.00 10.87,11.72 10.42,12.39 10.91,13.02 10.14,12.79 9.70,13.46 9.67,12.66 8.90,12.44 9.65,12.17"/>"##.to_string(),
        _ => return None,
    };
    // the thin edge keeps white and black stripes visible on light and dark menus
    Some(format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><clipPath id="f"><rect y="4" width="24" height="16" rx="1.5"/></clipPath><g clip-path="url(#f)">{art}</g><rect x=".4" y="4.4" width="23.2" height="15.2" rx="1.2" fill="none" stroke="#808080" stroke-opacity=".6" stroke-width=".8"/></svg>"##
    ))
}

/// A language's flag as an image, like `rgba`.
pub fn flag(code: &str, px: u32) -> Option<(Vec<u8>, u32, u32)> {
    draw(&flag_svg(code)?, px)
}

/// For the right-click menus built in the UI.
#[tauri::command]
pub fn menu_icon(id: String, dark: bool) -> Option<(Vec<u8>, u32, u32)> {
    rgba(&id, dark, 36)
}

#[cfg(test)]
mod tests {
    #[test]
    fn every_icon_draws() {
        for id in super::specs().keys() {
            let (px, w, h) = super::rgba(id, true, 36).expect(id);
            assert_eq!((w, h, px.len()), (36, 36, 36 * 36 * 4));
            assert!(px.chunks(4).any(|p| p[3] > 0), "{id} drew nothing");
        }
        assert!(super::specs().len() > 80);
    }

    /// Every language in the 🌐 menu has a flag, and no two look the same.
    #[test]
    fn every_language_has_a_flag() {
        let ts = include_str!("../../src/lib/i18n.ts");
        let codes: Vec<&str> = ts.split("{ code: \"").skip(1).map(|s| s.split('"').next().unwrap()).collect();
        assert!(codes.len() >= 8, "{codes:?}");
        let drawn: Vec<_> = codes.iter().map(|c| super::flag(c, 36).unwrap_or_else(|| panic!("no flag for {c}")).0).collect();
        for (i, a) in drawn.iter().enumerate() {
            assert!(a.chunks(4).filter(|p| p[3] == 255).count() > 700, "{} drew too little", codes[i]);
            assert!(drawn[..i].iter().all(|b| a != b), "{} looks like another", codes[i]);
        }
    }

    /// The dot is orange, inside the picture, and leaves most of the icon as it was.
    #[test]
    fn the_update_dot() {
        let plain = super::rgba("tools.shortcuts", true, 36).unwrap().0;
        let mut dotted = plain.clone();
        super::dot(&mut dotted, 36);
        let at = |x: usize, y: usize| &dotted[(y * 36 + x) * 4..][..4];
        assert_eq!(at(29, 6), &[0xf5, 0x8a, 0x1f, 255]);
        let changed = plain.chunks(4).zip(dotted.chunks(4)).filter(|(a, b)| a != b).count();
        assert!((100..300).contains(&changed), "{changed}");
    }

    #[test]
    fn line_widths_scale() {
        assert_eq!(super::scale_widths(r#"<path stroke-width="2"/><g stroke-width="1.5">"#, 1.5), r#"<path stroke-width="3"/><g stroke-width="2.25">"#);
    }
}
