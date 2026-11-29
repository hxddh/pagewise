//! Usage: pagewise-ocr-native-spike <model-dir> <scans-dir> <out-dir> [doc-id ...]
//!
//! For every page listed in `<scans-dir>/manifest.json` (rotation 0 only, as
//! in eval/ocr.eval.ts) writes `<out-dir>/<doc>/p<page>.json`:
//! `{ "engine", "ms", "width", "height", "spans": [{ "text", "confidence", "quad": [[x,y]x4] }] }`
//! in image pixels, top-left origin. An output is reused only while it is newer
//! than its page image and was made by the same model revision.
use pdf_inspector::vision::{
    ModelDownloadPolicy, ModelStore, OarOcrEngine, OcrEngine, OcrMode, OcrOptions,
    PageTransform, RenderPixelFormat, RenderedPage, PP_OCR_V6_SMALL,
};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::Instant;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 4 {
        eprintln!("usage: {} <model-dir> <scans-dir> <out-dir> [doc-id ...]", args[0]);
        std::process::exit(2);
    }
    let (model_dir, scans, out) = (&args[1], PathBuf::from(&args[2]), PathBuf::from(&args[3]));
    let only: Vec<&String> = args[4..].iter().collect();

    let options = OcrOptions::new()
        .mode(OcrMode::Force)
        .model_directory(model_dir)
        .model_downloads(ModelDownloadPolicy::Offline);
    let models = ModelStore::from_options(&options)?.resolve(&PP_OCR_V6_SMALL)?;
    let started = Instant::now();
    let engine = OarOcrEngine::from_models(&models)?;
    eprintln!("engine ready in {} ms ({})", started.elapsed().as_millis(), models.revision());

    let manifest: Value = serde_json::from_str(&std::fs::read_to_string(scans.join("manifest.json"))?)?;
    for (doc, entry) in manifest.as_object().ok_or("manifest is not an object")? {
        if !only.is_empty() && !only.iter().any(|d| *d == doc) {
            continue;
        }
        for page in entry["pages"].as_array().ok_or("pages missing")? {
            if page["rotation"].as_i64().unwrap_or(0) != 0 {
                continue;
            }
            let n = page["page"].as_u64().ok_or("page missing")? as u32;
            let target = out.join(doc).join(format!("p{n}.json"));
            let source = scans.join(page["image"].as_str().ok_or("image missing")?);
            if is_fresh(&target, &source, models.revision()) {
                continue;
            }
            let img = image::open(&source)?.to_rgb8();
            let (w, h) = img.dimensions();
            // Pixel space only: the transform is identity-scaled; the TS side maps to PDF points.
            let transform = PageTransform::from_corners(w, h, (0.0, 0.0), (f64::from(w), 0.0), (0.0, f64::from(h)))
                .ok_or("bad transform")?;
            let rendered = RenderedPage::new(
                n, w as f32, h as f32, w, h, (w as usize) * 3, RenderPixelFormat::Rgb8, img.into_raw(), transform,
            )?;
            let t = Instant::now();
            let result = engine.recognize(std::slice::from_ref(&rendered), &options)?;
            let ms = t.elapsed().as_secs_f64() * 1000.0;
            let spans: Vec<Value> = result[0]
                .spans
                .iter()
                .map(|s| {
                    let quad: Vec<[f32; 2]> = s.polygon.points.iter().map(|p| [p.x, p.y]).collect();
                    json!({ "text": s.text, "confidence": s.confidence, "quad": quad })
                })
                .collect();
            std::fs::create_dir_all(target.parent().unwrap())?;
            std::fs::write(
                &target,
                serde_json::to_string(&json!({
                    "engine": models.revision(), "ms": ms, "width": w, "height": h, "spans": spans,
                }))?,
            )?;
            eprintln!("{doc} p{n}: {} spans, {:.0} ms", result[0].spans.len(), ms);
        }
    }
    Ok(())
}

/// Whether `target` still describes `source`: written after the image and by this model.
fn is_fresh(target: &std::path::Path, source: &std::path::Path, revision: &str) -> bool {
    let newer = match (std::fs::metadata(target), std::fs::metadata(source)) {
        (Ok(t), Ok(s)) => matches!((t.modified(), s.modified()), (Ok(a), Ok(b)) if a >= b),
        _ => false,
    };
    newer
        && std::fs::read_to_string(target)
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .is_some_and(|v| v["engine"].as_str() == Some(revision))
}
