//! Inner Engraving: a crystal's dots in its image, and the job they make.
use pilight_core::crystal::{image, read, Shape, NOT_YET};
use pilight_core::model::{Doc, ImageItem, Item, Layer, LayerMode, Path, Pt, VectorItem};
use pilight_core::{generate, machine, plan, raster, simulated_gcode, ImageStore, Machine};

const SIZE: [f64; 3] = [50.0, 40.0, 80.0];
/// mm from the left, the front and the bottom, as the plugin sends them
fn raw(dots: &[[f64; 3]]) -> Vec<u8> {
    dots.iter().flat_map(|d| (0..3).flat_map(|i| ((d[i] / SIZE[i] * 65535.0).round() as u16).to_le_bytes())).collect()
}
fn galvo() -> Machine {
    machine::presets().into_iter().find(|m| m.name.contains("UV")).unwrap()
}
fn setup(dots: &[[f64; 3]], m: &Machine) -> (Doc, ImageStore) {
    let png = image(&raw(dots), SIZE, 1.54, Shape::Block).unwrap();
    let mut store = ImageStore::new();
    store.insert("i".into(), raster::decode_gray(&png).unwrap());
    store.crystals.insert("i".into(), read(&png).unwrap().unwrap());
    let im: ImageItem = serde_json::from_value(serde_json::json!({"id": "c", "layerId": "a", "imageId": "i", "x": m.bed_w / 2.0 - 25.0, "y": m.bed_h / 2.0 - 20.0, "w": 50, "h": 40})).unwrap();
    let layer = Layer { id: "a".into(), name: "Crystal".into(), mode: LayerMode::Inner, dot_time: 200.0, speed: 1200.0, ..Default::default() };
    (Doc { layers: vec![layer], items: vec![Item::Image(im)], ..Default::default() }, store)
}

#[test]
fn the_image_keeps_the_dots() {
    let mut r = 7u64;
    let mut next = |max: f64| { r ^= r << 13; r ^= r >> 7; r ^= r << 17; (r % 65536) as f64 / 65535.0 * max };
    let dots: Vec<[f64; 3]> = (0..20_000).map(|i| [next(50.0), next(40.0), (i % 200) as f64 * 0.4]).collect();
    let png = image(&raw(&dots), SIZE, 1.54, Shape::Block).unwrap();
    let c = read(&png).unwrap().unwrap();
    assert_eq!((c.size, c.index, c.sheets.len()), (SIZE, 1.54, 200));
    // every dot is there, with the front at the bottom of the design
    let code = |v: f64, i: usize| (v / SIZE[i] * 65535.0).round() as u16;
    let mut was: Vec<_> = dots.iter().map(|d| [0, 1, 2].map(|i| code(d[i], i))).collect();
    let mut is: Vec<_> = c.sheets.iter().flat_map(|s| s.dots.iter().map(|d| [code(d[0] as f64 + 25.0, 0), code(20.0 - d[1] as f64, 1), code(s.z, 2)])).collect();
    was.sort();
    is.sort();
    assert!(was == is);
    // some of them to look at: as many as asked for, inside, y to the back
    let few = pilight_core::crystal::some(&c, 5000);
    let v: Vec<f32> = few.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect();
    assert!(v.len() == 15_000 && v.chunks_exact(3).all(|p| p[0].abs() <= 25.0 && p[1].abs() <= 20.0 && (0.0..=80.0).contains(&p[2])));
    assert_eq!(pilight_core::crystal::some(&read(&image(&raw(&[[5.0, 5.0, 8.0]]), SIZE, 1.54, Shape::Block).unwrap()).unwrap().unwrap(), 9)[..12].chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap()).round()).collect::<Vec<_>>(), [-20.0, -15.0, 8.0]);
    // short ways from one to the next: 100 dots on 50 × 40 mm, in rows
    let way = |s: &[[f32; 2]]| s.windows(2).map(|w| (w[0][0] - w[1][0]).hypot(w[0][1] - w[1][1]) as f64).sum::<f64>();
    let all: f64 = c.sheets.iter().map(|s| way(&s.dots)).sum::<f64>() / 200.0;
    assert!(all < 2000.0, "{all}");
    // other images have none, and it's still an ordinary image
    assert!(read(b"\x89PNG\r\n\x1a\nnothing").is_none() && read(b"JPEG").is_none());
    assert_eq!(raster::picture_size(&png), Some((1000, 800)));
}

#[test]
fn broken_ones_say_so() {
    let png = image(&raw(&[[1.0, 1.0, 1.0], [2.0, 2.0, 2.0]]), SIZE, 1.54, Shape::Sphere).unwrap();
    for i in 0..png.len() {
        for v in [0, 1, 127, 255] {
            let mut b = png.clone();
            b[i] = v;
            let _ = read(&b);
        }
        let _ = read(&png[..i]);
    }
    assert!(image(&[], SIZE, 1.54, Shape::Block).is_err() && image(&[0; 7], SIZE, 1.54, Shape::Block).is_err());
    assert!(image(&[0; 6], [f64::NAN, 1.0, 1.0], 1.54, Shape::Block).is_err() && image(&[0; 6], SIZE, 0.5, Shape::Block).is_err());
}

#[test]
fn from_the_bottom_up_with_the_focus_for_the_glass() {
    let m = galvo();
    let (doc, store) = setup(&[[25.0, 20.0, 70.0], [25.0, 20.0, 3.0], [45.0, 20.0, 3.0], [25.0, 30.0, 40.0]], &m);
    let job = plan::plan(&doc, &m, &store).unwrap();
    let depths: Vec<f64> = job.sections.iter().map(|s| s.depth).collect();
    for (d, want) in depths.iter().zip([77.0, 40.0, 10.0]) {
        assert!((d - want / 1.54).abs() < 0.01, "{depths:?}");
    }
    let low: Vec<_> = job.sections[0].moves.iter().collect();
    assert_eq!(low.len(), 4);
    // in the middle of the field straight down; 20 mm out aimed a little farther, as the glass bends it back
    let mid = m.bed_w / 2.0;
    assert!(low[0].rapid && (low[0].x - mid).abs() < 0.002 && low[2].x > mid + 20.0 && low[2].x < mid + 20.5, "{low:?}");
    // the front of the crystal is at the bottom of the design
    assert!(job.sections[1].moves.first().unwrap().y < m.bed_h / 2.0 - 9.9);
    // a dot fires for its time
    let (from, to) = (low[0], low[1]);
    assert!(!to.rapid && (((to.x - from.x) / to.feed * 60e6) - 200.0).abs() < 0.5);
    // two passes: the whole layer again before the next
    let mut twice = doc.clone();
    twice.layers[0].passes = 2;
    assert_eq!(plan::plan(&twice, &m, &store).unwrap().sections[0].moves.len(), 8);
}

#[test]
fn a_job_of_its_own() {
    let m = galvo();
    let (mut doc, store) = setup(&[[25.0, 20.0, 70.0]], &m);
    let out = generate(&doc, &m, &store).unwrap();
    // nothing that could be sent
    assert!(out.gcode.lines().all(|l| l.starts_with(';')) && out.warnings.iter().any(|w| w == NOT_YET));
    assert!(simulated_gcode(&doc, &m, &store).unwrap().0.contains("S800"));
    // another layer without anything on it, or switched off, is all right
    let line = Path::new(vec![Pt::new(1.0, 1.0), Pt::new(9.0, 1.0)], false);
    doc.layers.push(Layer { id: "b".into(), ..Default::default() });
    assert!(generate(&doc, &m, &store).is_ok());
    doc.items.push(Item::Vector(VectorItem { id: "v".into(), layer_id: "b".into(), name: "l".into(), paths: vec![line], group_id: None }));
    assert!(generate(&doc, &m, &store).err().unwrap().contains("job of its own"));
    doc.layers[1].enabled = false;
    assert!(generate(&doc, &m, &store).is_ok());
    if let Item::Vector(v) = &mut doc.items[1] { v.layer_id = "a".into(); }
    assert!(generate(&doc, &m, &store).err().unwrap().contains("holds one crystal"));
    doc.items.pop();
    let Item::Image(im) = &mut doc.items[0] else { panic!() };
    im.w = 60.0;
    assert!(generate(&doc, &m, &store).err().unwrap().contains("stretched"));
    assert!(generate(&doc, &m, &ImageStore::from([("i".to_string(), raster::GrayImage { w: 1, h: 1, data: vec![0.0] })])).err().unwrap().contains("isn't of a crystal"));
    // partly off the work area: what's inside, and it says so
    let m = Machine { inner_area: m.bed_w, ..m };
    let (mut doc, store) = setup(&[[1.0, 20.0, 70.0], [49.0, 20.0, 70.0]], &m);
    let Item::Image(im) = &mut doc.items[0] else { panic!() };
    im.x = -25.0;
    let out = generate(&doc, &m, &store).unwrap();
    assert!(out.preview.len() == 2 && out.off_bed.unwrap().contains("outside"));
}

#[test]
fn only_as_far_as_its_lens() {
    // 50 mm wide, its middle 20 mm to the right of the lens's: the right 10 mm are beyond 35
    let dots = [[1.0, 20.0, 40.0], [30.0, 20.0, 40.0], [45.0, 20.0, 40.0]];
    for (area, shown) in [(0.0, 2), (100.0, 3), (40.0, 1)] {
        let m = Machine { bed_w: 200.0, bed_h: 200.0, inner_area: area, ..galvo() };
        let (mut doc, store) = setup(&dots, &m);
        let Item::Image(im) = &mut doc.items[0] else { panic!() };
        im.x += 20.0;
        let out = generate(&doc, &m, &store).unwrap();
        assert_eq!((out.preview.len(), out.off_bed.is_some()), (shown * 2, shown < 3), "{area}");
    }
}

#[test]
fn a_big_one() {
    let t = std::time::Instant::now();
    let m = galvo();
    let dots: Vec<[f64; 3]> = (0..1_000_000usize).map(|i| { let a = i as f64 * 0.7; [25.0 + 15.0 * a.cos(), 20.0 + 15.0 * a.sin(), 10.0 + (i / 2500) as f64 * 0.08] }).collect();
    let (doc, store) = setup(&dots, &m);
    let made = t.elapsed();
    let out = generate(&doc, &m, &store).unwrap();
    println!("made {made:?}, planned {:?}, {:.0} s to engrave, {} of {} moves shown", t.elapsed() - made, out.stats.time_s, out.preview.len(), out.preview_of);
    assert!(out.stats.time_s > 300.0 && out.stats.time_s < 6000.0);
    assert!((out.preview.last().unwrap()[6] as f64 / out.stats.time_s - 1.0).abs() < 1e-4 && !out.listed_only);
}

/// The virtual laser gets every dot where it comes out, at its height, from the bottom up.
#[test]
fn simulated_in_depth() {
    let m = galvo();
    let dots = [[25.0, 20.0, 70.0], [25.0, 20.0, 3.0], [45.0, 20.0, 3.0], [25.0, 30.0, 40.0]];
    let (doc, store) = setup(&dots, &m);
    let (code, _) = simulated_gcode(&doc, &m, &store).unwrap();
    let mut emu = grbl_sim::Emulator::new(m.bed_w, m.bed_h, m.max_rate);
    emu.take_output();
    for l in code.lines() {
        emu.feed(format!("{l}\n").as_bytes());
        for _ in 0..200 { emu.tick(0.01); }
        let said = emu.take_output();
        assert!(!said.contains("error") && !said.contains("ALARM"), "{l}: {said}");
    }
    let mut at: Vec<[f64; 3]> = vec![];
    for b in emu.take_burns().iter().filter(|b| b.power > 0.0) {
        let (x, y) = m.to_design(b.x0 as f64, b.y0 as f64);
        let p = [x - m.bed_w / 2.0 + 25.0, m.bed_h / 2.0 + 20.0 - y, SIZE[2] + b.z0 as f64 * 1.54];
        if at.last().is_none_or(|l| (0..3).any(|i| (l[i] - p[i]).abs() > 0.05)) { at.push(p); }
    }
    assert_eq!(at.len(), 4, "{at:?}");
    for (p, want) in at.iter().zip([dots[1], dots[2], dots[3], dots[0]]) {
        assert!((0..3).all(|i| (p[i] - want[i]).abs() < 0.02), "{at:?}");
    }
}
