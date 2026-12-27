//! Rotated and mirrored bitmaps engrave where they appear on screen.

use pilight_core::model::*;
use pilight_core::raster::GrayImage;
use pilight_core::{generate, machine, ImageStore};

/// Returns (burn bbox, burned area mm²) for one image item.
fn burn(img: GrayImage, x: f64, y: f64, w: f64, h: f64, rotation: f64, flip_x: bool) -> (f64, f64, f64, f64, f64) {
    burn_skewed(img, (x, y, w, h), rotation, flip_x, 0.0, 0.0)
}

fn burn_skewed(img: GrayImage, (x, y, w, h): (f64, f64, f64, f64), rotation: f64, flip_x: bool, skew: f64, angle: f64) -> (f64, f64, f64, f64, f64) {
    let mut store = ImageStore::new();
    store.insert("i".into(), img);
    let mut doc = Doc::default();
    doc.layers.push(Layer { id: "a".into(), mode: LayerMode::Image, dither: Dither::Threshold, interval: 0.1, overscan: 0.0, scan_angle: angle, ..Default::default() });
    doc.items.push(Item::Image(ImageItem {
        id: "1".into(),
        layer_id: "a".into(),
        name: "img".into(),
        image_id: "i".into(),
        x, y, w, h,
        brightness: 0.0, contrast: 0.0, gamma: 1.0, invert: false, black_point: 0.0, white_point: 1.0, sharpen: 0.0, sharpen_radius: 0.3, mask: vec![],
        rotation, skew, flip_x, flip_y: false,
    }));
    let m = machine::presets().remove(0);
    let out = generate(&doc, &m, &store).unwrap();
    let b = out.stats.bbox;
    (b.min_x, b.min_y, b.max_x, b.max_y, out.stats.cut_mm * 0.1)
}

fn black(w: usize, h: usize) -> GrayImage {
    GrayImage { w, h, data: vec![0.0; w * h] }
}

fn near(a: f64, b: f64, t: f64) -> bool {
    (a - b).abs() <= t
}

#[test]
fn unrotated_is_unchanged() {
    let (x0, y0, x1, y1, area) = burn(black(200, 100), 100.0, 100.0, 20.0, 10.0, 0.0, false);
    assert!(near(x0, 100.0, 0.01) && near(x1, 120.0, 0.01) && near(y0, 100.05, 0.01) && near(y1, 109.95, 0.01), "{x0} {y0} {x1} {y1}");
    assert!(near(area, 200.0, 0.5), "area {area}");
}

#[test]
fn rotated_90_swaps_extent_about_centre() {
    // 20×10 centered at (110, 105) → after 90° it spans 10 wide × 20 tall around the same center
    let (x0, y0, x1, y1, area) = burn(black(200, 100), 100.0, 100.0, 20.0, 10.0, 90.0, false);
    assert!(near(x1 - x0, 10.0, 0.25) && near(y1 - y0, 20.0, 0.25), "extent {} × {}", x1 - x0, y1 - y0);
    assert!(near((x0 + x1) / 2.0, 110.0, 0.15) && near((y0 + y1) / 2.0, 105.0, 0.15), "center {} {}", (x0 + x1) / 2.0, (y0 + y1) / 2.0);
    assert!(near(area, 200.0, 4.0), "area {area}");
}

#[test]
fn rotated_45_keeps_area_and_grows_bbox() {
    let (x0, y0, x1, y1, area) = burn(black(200, 200), 100.0, 100.0, 20.0, 20.0, 45.0, false);
    let d = 20.0 * std::f64::consts::SQRT_2;
    assert!(near(x1 - x0, d, 0.4) && near(y1 - y0, d, 0.4), "extent {} × {} (expected {d})", x1 - x0, y1 - y0);
    assert!(near(area, 400.0, 8.0), "a diamond still has the square's area: {area}");
}

#[test]
fn mirrored_image_burns_the_other_side() {
    // left half black, right half white
    let mut img = GrayImage { w: 200, h: 100, data: vec![1.0; 200 * 100] };
    for y in 0..100 {
        for x in 0..100 {
            img.data[y * 200 + x] = 0.0;
        }
    }
    let (x0, _, x1, _, _) = burn(img.clone(), 100.0, 100.0, 20.0, 10.0, 0.0, false);
    assert!(near(x0, 100.0, 0.15) && near(x1, 110.0, 0.15), "plain: left half {x0}..{x1}");
    let (x0, _, x1, _, _) = burn(img.clone(), 100.0, 100.0, 20.0, 10.0, 0.0, true);
    assert!(near(x0, 110.0, 0.15) && near(x1, 120.0, 0.15), "mirrored: right half {x0}..{x1}");
    // mirrored + 180° = back on the left, but upside down (same black half for this image)
    let (x0, _, x1, _, _) = burn(img, 100.0, 100.0, 20.0, 10.0, 180.0, true);
    assert!(near(x0, 100.0, 0.15) && near(x1, 110.0, 0.15), "mirrored+180°: {x0}..{x1}");
}

#[test]
fn skewed_leans_and_keeps_its_area() {
    // the bottom goes right by half the height, the top left: 40 × 20 becomes 50 wide
    let (x0, y0, x1, y1, area) = burn_skewed(black(400, 200), (100.0, 100.0, 40.0, 20.0), 0.0, false, 0.5, 0.0);
    assert!(near(x0, 95.0, 0.2) && near(x1, 145.0, 0.2) && near(y0, 100.0, 0.2) && near(y1, 120.0, 0.2), "{x0} {y0} {x1} {y1}");
    assert!(near(area, 800.0, 8.0), "area {area}");
}

#[test]
fn skewed_turned_and_mirrored_burns_where_it_shows() {
    // a dark patch in the picture's top left corner, from 0 to a tenth of its width and height
    let mut img = GrayImage { w: 400, h: 200, data: vec![1.0; 400 * 200] };
    for y in 0..20 {
        for x in 0..40 {
            img.data[y * 400 + x] = 0.0;
        }
    }
    for (rot, flip, angle) in [(0.0, false, 0.0), (30.0, false, 0.0), (-75.0, true, 0.0), (30.0, true, 45.0)] {
        let (x0, y0, x1, y1, _) = burn_skewed(img.clone(), (100.0, 100.0, 40.0, 20.0), rot, flip, -0.6, angle);
        // the patch's corners as the canvas shows them: mirrored, leaning, then turned about the center
        let (s, c) = (rot as f64).to_radians().sin_cos();
        let at = |u: f64, v: f64| {
            let u = if flip { -u } else { u } - 0.6 * v;
            (120.0 + u * c - v * s, 110.0 + u * s + v * c)
        };
        let p = [at(-20.0, -10.0), at(-16.0, -10.0), at(-16.0, -8.0), at(-20.0, -8.0)];
        let lo = p.iter().fold((f64::MAX, f64::MAX), |a, q| (a.0.min(q.0), a.1.min(q.1)));
        let hi = p.iter().fold((f64::MIN, f64::MIN), |a, q| (a.0.max(q.0), a.1.max(q.1)));
        assert!(near(x0, lo.0, 0.3) && near(y0, lo.1, 0.3) && near(x1, hi.0, 0.3) && near(y1, hi.1, 0.3), "{rot}° {flip} scanned at {angle}: {x0} {y0} {x1} {y1}, not {lo:?} {hi:?}");
    }
}
