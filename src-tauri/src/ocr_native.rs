//! Local OCR in Rust (v31): PDFium renders a page, PP-OCRv6 reads it.
//!
//! Replaces the webview's tesseract.js. Recognition was measured on the
//! evaluation corpus before the switch (`docs/reviews/2026-11-29-native-ocr-spike.md`):
//! 98.9% of quotes located against tesseract's 87.5%, Chinese 98.9% against
//! 88.0%, tables 98.4% against 71.7%, at the same speed.
//!
//! This module only renders and recognises. It returns each detected line
//! in bitmap pixels together with the bitmap→PDF transform, and the front end
//! lays the lines out with the same `ocrPageFrom` that ordered tesseract's
//! words — so reading order, column handling and the run mapping citations
//! are located in stay exactly as validated. The transform comes from PDFium
//! itself, so `/Rotate` and crop-box offsets are already in it.
//!
//! Tauri-free on purpose: `eval/extract` includes this file by path and tests
//! it against the same fixtures as `inspect.rs`.
use pdf_inspector::vision::{
    ModelDownloadPolicy, ModelStore, OarOcrEngine, OcrEngine, OcrMode, OcrOptions, PageTransform,
    PdfiumRenderer, RenderOptions, RenderPixelFormat, RenderedPage, ONNX_RUNTIME_LIBRARY_ENV,
    PP_OCR_V6_SMALL,
};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// Where the bundled runtime pieces live.
#[derive(Debug, Clone)]
pub struct OcrPaths {
    /// Directory holding the PP-OCRv6 Small model files.
    pub models: PathBuf,
    /// The ONNX Runtime 1.28 shared library.
    pub onnxruntime: PathBuf,
    /// The PDFium shared library.
    pub pdfium: PathBuf,
}

/// One detected text line, in bitmap pixels (top-left origin).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct OcrLine {
    pub text: String,
    /// 0–1.
    pub confidence: f32,
    /// Four corners as the engine gave them.
    pub quad: [[f32; 2]; 4],
}

/// One recognised page.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrPageOut {
    pub page: u32,
    pub width: u32,
    pub height: u32,
    /// Bitmap pixel → PDF user space (points, bottom-left origin):
    /// `x' = a·x + b·y + e`, `y' = c·x + d·y + f`, as `[a, b, c, d, e, f]`.
    pub to_pdf: [f64; 6],
    pub lines: Vec<OcrLine>,
    /// Mean line confidence, 0–1; 0 when nothing was read.
    pub confidence: f32,
    /// Recognition time for this page.
    pub ms: u64,
}

/// OCR backend: CPU multi-worker `OarOcrEngine`, or hardware-accelerated CoreML
/// on Apple Silicon macOS with automatic CPU fallback (42.0).
enum OcrBackend {
    Cpu(OarOcrEngine),
    #[cfg(all(target_os = "macos", feature = "coreml-ocr"))]
    CoreMl(CoreMlOcrEngine),
}

#[cfg(all(target_os = "macos", feature = "coreml-ocr"))]
struct CoreMlOcrEngine {
    detector: oar_ocr::predictors::TextDetectionPredictor,
    recognizer: oar_ocr::predictors::TextRecognitionPredictor,
    detection_path: PathBuf,
    cache_dir: Option<String>,
    escalated: std::sync::OnceLock<Option<oar_ocr::predictors::TextDetectionPredictor>>,
}

#[cfg(all(target_os = "macos", feature = "coreml-ocr"))]
impl CoreMlOcrEngine {
    fn session_config(cache_dir: Option<&str>) -> oar_ocr::core::config::onnx::OrtSessionConfig {
        use oar_ocr::core::config::onnx::{
            OrtCoreMLConfig, OrtExecutionProvider, OrtSessionConfig,
        };
        let coreml_cfg = OrtCoreMLConfig {
            model_cache_dir: cache_dir.map(str::to_string),
            ..Default::default()
        };
        OrtSessionConfig::new()
            .with_intra_threads(2)
            .with_inter_threads(1)
            .with_parallel_execution(false)
            .with_coreml_config(coreml_cfg)
            .with_execution_providers(vec![
                OrtExecutionProvider::CoreML {
                    ane_only: Some(false),
                    subgraphs: Some(true),
                },
                OrtExecutionProvider::CPU,
            ])
    }

    fn det_config(limit: u32) -> oar_ocr::domain::tasks::TextDetectionConfig {
        oar_ocr::domain::tasks::TextDetectionConfig {
            limit_side_len: Some(limit),
            limit_type: Some(oar_ocr::processors::LimitType::Max),
            max_side_len: Some(4000),
            unclip_ratio: 2.0,
            ..Default::default()
        }
    }

    fn try_load(
        onnxruntime: &Path,
        models: &pdf_inspector::vision::ModelPaths,
    ) -> Result<Self, String> {
        use pdf_inspector::vision::ModelArtifactKind;
        let _ =
            ort::init_from(onnxruntime).map_err(|e| format!("ONNX Runtime init failed: {e}"))?;
        let det = models
            .get(ModelArtifactKind::TextDetection)
            .ok_or_else(|| "missing text detection model".to_string())?
            .to_path_buf();
        let rec = models
            .get(ModelArtifactKind::TextRecognition)
            .ok_or_else(|| "missing text recognition model".to_string())?;
        let dict = models
            .get(ModelArtifactKind::CharacterDictionary)
            .ok_or_else(|| "missing character dictionary".to_string())?;
        let cache_dir = std::env::temp_dir().join("pagewise-coreml-cache");
        let _ = std::fs::create_dir_all(&cache_dir);
        let cache_str = cache_dir.to_str().map(str::to_string);
        let detector = oar_ocr::predictors::TextDetectionPredictor::builder()
            .with_config(Self::det_config(960))
            .with_ort_config(Self::session_config(cache_str.as_deref()))
            .build(&det)
            .map_err(|e| format!("CoreML detector failed: {e}"))?;
        let recognizer = oar_ocr::predictors::TextRecognitionPredictor::builder()
            .dict_path(dict)
            .with_ort_config(Self::session_config(cache_str.as_deref()))
            .build(rec)
            .map_err(|e| format!("CoreML recognizer failed: {e}"))?;
        Ok(Self {
            detector,
            recognizer,
            detection_path: det,
            cache_dir: cache_str,
            escalated: std::sync::OnceLock::new(),
        })
    }

    fn escalated_detector(&self) -> Option<&oar_ocr::predictors::TextDetectionPredictor> {
        self.escalated
            .get_or_init(|| {
                oar_ocr::predictors::TextDetectionPredictor::builder()
                    .with_config(Self::det_config(2560))
                    .with_ort_config(Self::session_config(self.cache_dir.as_deref()))
                    .build(&self.detection_path)
                    .ok()
            })
            .as_ref()
    }

    fn recognize_page(
        &self,
        page: &RenderedPage,
        options: &OcrOptions,
    ) -> Result<OcrPageOut, String> {
        // The same option checks and confidence floor as the CPU engine (43):
        // this path used to ignore `options` entirely. Untested on CI (macOS only).
        if options.mode == OcrMode::Off {
            return Err("OCR is disabled".to_string());
        }
        if !options.minimum_confidence.is_finite()
            || !(0.0..=1.0).contains(&options.minimum_confidence)
        {
            return Err("invalid minimum OCR confidence".to_string());
        }
        use oar_ocr::oarocr::{EdgeProcessor, TextCroppingProcessor};
        let (w, h) = (page.width(), page.height());
        let mut tight = Vec::with_capacity((w as usize) * (h as usize) * 3);
        for row in page.pixels().chunks(page.stride()).take(h as usize) {
            tight.extend_from_slice(&row[..(w as usize) * 3]);
        }
        let img = Arc::new(
            image::RgbImage::from_raw(w, h, tight)
                .ok_or_else(|| "invalid RGB render buffer".to_string())?,
        );
        let longest = w.max(h) as f32;
        let mut boxes = if longest > 1920.0 {
            if let Some(esc) = self.escalated_detector() {
                esc.predict(vec![(*img).clone()])
                    .ok()
                    .and_then(|mut r| r.detections.pop())
                    .map(|d| d.into_iter().map(|x| x.bbox).collect::<Vec<_>>())
            } else {
                None
            }
        } else {
            None
        };
        if boxes.is_none() {
            let mut det = self
                .detector
                .predict(vec![(*img).clone()])
                .map_err(|e| format!("CoreML detection failed: {e}"))?;
            let std_boxes: Vec<_> = det
                .detections
                .pop()
                .unwrap_or_default()
                .into_iter()
                .map(|x| x.bbox)
                .collect();
            let downscale = (960.0 / longest).min(1.0);
            if downscale < 1.0 && std_boxes.len() >= 80 {
                let mut heights: Vec<f32> = std_boxes
                    .iter()
                    .map(|b| {
                        let (mut lo, mut hi) = (f32::MAX, f32::MIN);
                        for p in &b.points {
                            lo = lo.min(p.y);
                            hi = hi.max(p.y);
                        }
                        (hi - lo).max(0.0)
                    })
                    .collect();
                heights.sort_by(|a, b| a.total_cmp(b));
                let med = heights[heights.len() / 2] * downscale;
                if med < 15.0 {
                    if let Some(esc) = self.escalated_detector() {
                        if let Ok(mut er) = esc.predict(vec![(*img).clone()]) {
                            boxes = Some(
                                er.detections
                                    .pop()
                                    .unwrap_or_default()
                                    .into_iter()
                                    .map(|x| x.bbox)
                                    .collect(),
                            );
                        }
                    }
                }
            }
            if boxes.is_none() {
                boxes = Some(std_boxes);
            }
        }
        let boxes = oar_ocr::processors::sort_quad_boxes(&boxes.unwrap_or_default());
        let crops = TextCroppingProcessor::new(true)
            .process((Arc::clone(&img), boxes.clone()))
            .map_err(|e| format!("crop failed: {e}"))?;
        let mut lines = Vec::with_capacity(boxes.len());
        let mut conf_sum = 0.0f32;
        for (bbox, crop) in boxes.iter().zip(crops) {
            let Some(crop) = crop else { continue };
            let crop = Arc::try_unwrap(crop).unwrap_or_else(|shared| (*shared).clone());
            let rec = self
                .recognizer
                .predict(vec![crop])
                .map_err(|e| format!("CoreML recognition failed: {e}"))?;
            let (Some(text), Some(conf)) =
                (rec.texts.into_iter().next(), rec.scores.into_iter().next())
            else {
                continue;
            };
            if text.trim().is_empty() || !conf.is_finite() {
                continue;
            }
            let conf = conf.clamp(0.0, 1.0);
            if conf < options.minimum_confidence || bbox.points.len() < 4 {
                continue;
            }
            // Clamped to the bitmap, as the CPU engine's quads are.
            let (wf, hf) = (w as f32, h as f32);
            let pt = |i: usize| {
                [
                    bbox.points[i].x.clamp(0.0, wf),
                    bbox.points[i].y.clamp(0.0, hf),
                ]
            };
            let quad = [pt(0), pt(1), pt(2), pt(3)];
            conf_sum += conf;
            lines.push(OcrLine {
                text,
                confidence: conf,
                quad,
            });
        }
        let confidence = if lines.is_empty() {
            0.0
        } else {
            conf_sum / lines.len() as f32
        };
        Ok(OcrPageOut {
            page: page.page(),
            width: w,
            height: h,
            to_pdf: coefficients(&page.transform()),
            lines,
            confidence,
            ms: 0,
        })
    }
}

/// Renderer and engine, loaded once and reused.
pub struct NativeOcr {
    renderer: PdfiumRenderer,
    backend: OcrBackend,
    options: OcrOptions,
    revision: String,
}

/// Set `ORT_DYLIB_PATH` once before worker threads read the environment (41.0).
pub fn configure_onnx_runtime_env(paths: &OcrPaths) {
    if std::env::var_os(ONNX_RUNTIME_LIBRARY_ENV).as_deref() != Some(paths.onnxruntime.as_os_str())
    {
        std::env::set_var(ONNX_RUNTIME_LIBRARY_ENV, &paths.onnxruntime);
    }
}

impl NativeOcr {
    /// Load the renderer and the engine from explicit paths, never from a
    /// search path: Windows can carry an older `onnxruntime.dll` in System32.
    pub fn load(paths: &OcrPaths) -> Result<Self, String> {
        // The engine reads the runtime's location from this variable only.
        // In the app this is already set at startup via `configure_onnx_runtime_env`;
        // only fall back here for tests/CLI that call `NativeOcr::load` directly.
        configure_onnx_runtime_env(paths);
        let renderer = PdfiumRenderer::load_from_path(&paths.pdfium)
            .map_err(|e| format!("PDFium could not be loaded: {e}"))?;
        let options = OcrOptions::new()
            .mode(OcrMode::Force)
            .model_directory(&paths.models)
            .model_downloads(ModelDownloadPolicy::Offline);
        let models = ModelStore::from_options(&options)
            .and_then(|store| store.resolve(&PP_OCR_V6_SMALL))
            .map_err(|e| format!("OCR models missing or damaged: {e}"))?;
        let revision = models.revision().to_string();
        #[cfg(all(target_os = "macos", feature = "coreml-ocr"))]
        if std::env::var_os("PAGEWISE_OCR_DISABLE_COREML").is_none() {
            if let Ok(coreml) = CoreMlOcrEngine::try_load(&paths.onnxruntime, &models) {
                return Ok(Self {
                    renderer,
                    backend: OcrBackend::CoreMl(coreml),
                    options,
                    revision: format!("{revision}+coreml"),
                });
            }
        }
        let engine = OarOcrEngine::from_models(&models)
            .map_err(|e| format!("OCR engine could not start: {e}"))?;
        Ok(Self {
            renderer,
            backend: OcrBackend::Cpu(engine),
            options,
            revision,
        })
    }

    /// The model revision, recorded with every cached result.
    pub fn revision(&self) -> &str {
        &self.revision
    }

    /// Recognise `pages` (1-based) of a PDF held in memory. `bytes` are the
    /// snapshot the caller pinned (decrypted already, for an unlocked file).
    /// Passes the whole batch to `OarOcrEngine::recognize` so its multi-worker
    /// Rayon pool runs pages in parallel while PDFium loads the PDF once (41.0).
    pub fn pdf_pages(
        &self,
        bytes: &[u8],
        pages: &[u32],
        dpi: f32,
    ) -> Result<Vec<OcrPageOut>, String> {
        if pages.is_empty() {
            return Ok(Vec::new());
        }
        let repaired = renderable(bytes);
        let rendered = self
            .renderer
            .render_pages(
                repaired.as_deref().map_or(bytes, Vec::as_slice),
                pages,
                None,
                &RenderOptions::new().dpi(dpi),
            )
            .map_err(|e| format!("page could not be rendered: {e}"))?;
        self.recognise_batch(&rendered)
    }

    /// Recognise a standalone image (PNG, JPEG, WebP, TIFF, BMP, GIF). Its
    /// "PDF" frame is the image's own: one unit per pixel, bottom-left origin,
    /// which is what image documents have always used.
    pub fn image(&self, bytes: &[u8]) -> Result<OcrPageOut, String> {
        self.recognise(&image_page(bytes)?)
    }

    /// Recognise only `rect` of a page (PDF points: x, y, width, height,
    /// bottom-left origin), rendered at `dpi` (v31 A9): a region the reader
    /// drew on a scan, read closer than the page was, with nothing outside it
    /// to confuse the line detector. Falls back to lower DPI on oversized sheets
    /// (A0/A1 drawings) that would exceed PDFium's 256 MiB bitmap cap (41.0).
    pub fn pdf_region(
        &self,
        bytes: &[u8],
        page: u32,
        rect: [f64; 4],
        dpi: f32,
    ) -> Result<OcrPageOut, String> {
        let repaired = renderable(bytes);
        let source = repaired.as_deref().map_or(bytes, Vec::as_slice);
        let mut try_dpi = dpi;
        let rendered = loop {
            match self.renderer.render_pages(
                source,
                &[page],
                None,
                &RenderOptions::new().dpi(try_dpi),
            ) {
                Ok(pages) => break pages,
                Err(_) if try_dpi > 200.0 => try_dpi = 200.0,
                Err(_) if try_dpi > 150.0 => try_dpi = 150.0,
                Err(_) if try_dpi > 100.0 => try_dpi = 100.0,
                Err(e) => return Err(format!("page could not be rendered: {e}")),
            }
        };
        self.recognise(&crop(
            rendered.first().ok_or("page could not be rendered")?,
            rect,
        )?)
    }

    /// `pdf_region` for a standalone image, `rect` in its own frame.
    pub fn image_region(&self, bytes: &[u8], rect: [f64; 4]) -> Result<OcrPageOut, String> {
        self.recognise(&crop(&image_page(bytes)?, rect)?)
    }

    /// Batch-recognise rendered pages in parallel first, then retry orientation
    /// only on non-blank pages that read poorly (41.0).
    fn recognise_batch(&self, pages: &[RenderedPage]) -> Result<Vec<OcrPageOut>, String> {
        if pages.len() <= 1 {
            return pages.iter().map(|p| self.recognise(p)).collect();
        }
        let started = Instant::now();
        let initial = self.recognise_many(pages)?;
        let per_page_ms = (started.elapsed().as_millis() as u64) / (pages.len().max(1) as u64);
        let mut out = Vec::with_capacity(pages.len());
        for (page, mut best) in pages.iter().zip(initial) {
            best.ms = per_page_ms;
            if needs_orientation_retry(page, &best) {
                let retry_start = Instant::now();
                best = self.retry_orientations(page, best)?;
                best.ms = per_page_ms + retry_start.elapsed().as_millis() as u64;
            }
            out.push(best);
        }
        Ok(out)
    }

    /// Recognise a page, turning it when it reads badly: PP-OCR has no
    /// orientation step, and a scan fed in sideways or upside down (or a page
    /// a reader turned with `/Rotate`) reads as noise. Only a page that reads
    /// poorly pays for the extra passes; the best-reading turn wins, and its
    /// transform still maps back to the page's PDF space.
    fn recognise(&self, page: &RenderedPage) -> Result<OcrPageOut, String> {
        let started = Instant::now();
        let mut best = self.recognise_once(page)?;
        if needs_orientation_retry(page, &best) {
            best = self.retry_orientations(page, best)?;
        }
        best.ms = started.elapsed().as_millis() as u64;
        Ok(best)
    }

    fn retry_orientations(
        &self,
        page: &RenderedPage,
        mut best: OcrPageOut,
    ) -> Result<OcrPageOut, String> {
        for quarter in [2u8, 1, 3] {
            let turned = turn(page, quarter)?;
            let read = self.recognise_once(&turned)?;
            if score(&read) > score(&best) {
                best = read;
            }
            // Require substantial text before early-breaking so a single high-confidence
            // symmetric glyph ("O", "0", "-") at 180° never aborts before 90°/270° (41.0).
            if best.confidence >= WELL_READ && char_count(&best) >= MIN_EARLY_BREAK_CHARS {
                break;
            }
        }
        Ok(best)
    }

    fn recognise_once(&self, page: &RenderedPage) -> Result<OcrPageOut, String> {
        let started = Instant::now();
        let mut results = self.recognise_many(std::slice::from_ref(page))?;
        let mut out = results.pop().ok_or("recognition returned nothing")?;
        out.ms = started.elapsed().as_millis() as u64;
        Ok(out)
    }

    fn recognise_many(&self, pages: &[RenderedPage]) -> Result<Vec<OcrPageOut>, String> {
        match &self.backend {
            #[cfg(all(target_os = "macos", feature = "coreml-ocr"))]
            OcrBackend::CoreMl(coreml) => pages
                .iter()
                .map(|page| coreml.recognize_page(page, &self.options))
                .collect(),
            OcrBackend::Cpu(engine) => {
                let results = engine
                    .recognize(pages, &self.options)
                    .map_err(|e| format!("recognition failed: {e}"))?;
                if results.len() != pages.len() {
                    return Err("recognition returned unexpected page count".to_string());
                }
                Ok(pages
                    .iter()
                    .zip(results)
                    .map(|(page, ocr)| {
                        let lines: Vec<OcrLine> = ocr
                            .spans
                            .into_iter()
                            .filter(|s| !s.text.trim().is_empty())
                            .map(|s| OcrLine {
                                text: s.text,
                                confidence: s.confidence,
                                quad: s.polygon.points.map(|p| [p.x, p.y]),
                            })
                            .collect();
                        let confidence = if lines.is_empty() {
                            0.0
                        } else {
                            lines.iter().map(|l| l.confidence).sum::<f32>() / lines.len() as f32
                        };
                        OcrPageOut {
                            page: page.page(),
                            width: page.width(),
                            height: page.height(),
                            to_pdf: coefficients(&page.transform()),
                            lines,
                            confidence,
                            ms: 0,
                        }
                    })
                    .collect())
            }
        }
    }
}

/// A standalone image as a page: its "PDF" frame is its own, one unit per
/// pixel, bottom-left origin, as image documents have always used.
fn image_page(bytes: &[u8]) -> Result<RenderedPage, String> {
    let img = decode_for_display(bytes)?;
    let (w, h) = img.dimensions();
    let (wf, hf) = (f64::from(w), f64::from(h));
    let transform = PageTransform::from_corners(w, h, (0.0, hf), (wf, hf), (0.0, 0.0))
        .ok_or("image has no area")?;
    RenderedPage::new(
        1,
        w as f32,
        h as f32,
        w,
        h,
        (w as usize) * 3,
        RenderPixelFormat::Rgb8,
        img.into_raw(),
        transform,
    )
    .map_err(|e| format!("image could not be prepared: {e}"))
}

/// The part of `page` under `rect` (PDF points: x, y, width, height), with a
/// few pixels of margin so a glyph on the edge is not cut, and a transform
/// that keeps every pixel on its PDF point.
fn crop(page: &RenderedPage, rect: [f64; 4]) -> Result<RenderedPage, String> {
    if page.format().bytes_per_pixel() != 3 {
        return Err("only RGB pages can be cropped".into());
    }
    let t = page.transform();
    let [x, y, w, h] = rect;
    let corners =
        [(x, y), (x + w, y), (x, y + h), (x + w, y + h)].map(|(px, py)| t.page_to_pixel(px, py));
    const MARGIN: f64 = 4.0;
    let bound = |pick: fn(&(f64, f64)) -> f64, low: bool, max: u32| {
        let v = corners.iter().map(pick).fold(
            if low { f64::MAX } else { f64::MIN },
            if low { f64::min } else { f64::max },
        );
        let v = if low {
            (v - MARGIN).floor()
        } else {
            (v + MARGIN).ceil()
        };
        v.clamp(0.0, f64::from(max)) as u32
    };
    let (x0, x1) = (
        bound(|c| c.0, true, page.width()),
        bound(|c| c.0, false, page.width()),
    );
    let (y0, y1) = (
        bound(|c| c.1, true, page.height()),
        bound(|c| c.1, false, page.height()),
    );
    if x1 <= x0 || y1 <= y0 {
        return Err("the region is not on the page".into());
    }
    let (cw, ch) = (x1 - x0, y1 - y0);
    let mut pixels = Vec::with_capacity((cw * ch) as usize * 3);
    for row in page
        .pixels()
        .chunks(page.stride())
        .skip(y0 as usize)
        .take(ch as usize)
    {
        pixels.extend_from_slice(&row[(x0 as usize) * 3..(x1 as usize) * 3]);
    }
    let at = |px: u32, py: u32| {
        let p = t.pixel_to_page(f64::from(px), f64::from(py));
        (f64::from(p.x), f64::from(p.y))
    };
    let transform = PageTransform::from_corners(cw, ch, at(x0, y0), at(x1, y0), at(x0, y1))
        .ok_or("the region has no area")?;
    RenderedPage::new(
        page.page(),
        page.page_width(),
        page.page_height(),
        cw,
        ch,
        (cw as usize) * 3,
        RenderPixelFormat::Rgb8,
        pixels,
        transform,
    )
    .map_err(|e| format!("region could not be prepared: {e}"))
}

/// An image as the reader sees it: EXIF orientation applied (as `<img>` and
/// `createImageBitmap` do, so OCR boxes match the preview), and transparency
/// composited onto white (dropping alpha can turn transparent pixels black).
fn decode_for_display(bytes: &[u8]) -> Result<image::RgbImage, String> {
    use image::{ImageDecoder, Limits};
    let err = |e: &dyn std::fmt::Display| format!("image could not be decoded: {e}");
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| err(&e))?;
    // Decompression-bomb limits (42.0, made real in 43). `Limits::max_alloc`
    // alone is not enough: image 0.25's JPEG decoder only checks the
    // dimensions, and `DynamicImage::from_decoder` never reserves against the
    // limit, so a JPEG declaring 16k×16k allocated ~768 MiB. The decoder's
    // own `total_bytes()` is therefore checked before any pixel is decoded.
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_SIDE);
    limits.max_image_height = Some(MAX_IMAGE_SIDE);
    // Headroom over the output cap for decoders' internal buffers (PNG rows,
    // TIFF strips).
    limits.max_alloc = Some(MAX_DECODED_BYTES + 64 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|e| err(&e))?;
    check_decode_budget(decoder.dimensions(), decoder.total_bytes())?;
    let orientation = decoder
        .orientation()
        .unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = image::DynamicImage::from_decoder(decoder).map_err(|e| err(&e))?;
    img.apply_orientation(orientation);
    if !img.color().has_alpha() {
        // `into_rgb8` moves an RGB8 image instead of copying it.
        return Ok(img.into_rgb8());
    }
    // Moved, not copied, when the image is RGBA8 already (the common case for
    // screenshots), so the peak is the decoded image plus the RGB output.
    let rgba = img.into_rgba8();
    let over_white = |c: u8, a: u8| {
        ((u16::from(c) * u16::from(a) + 255 * (255 - u16::from(a)) + 127) / 255) as u8
    };
    Ok(image::RgbImage::from_fn(
        rgba.width(),
        rgba.height(),
        |x, y| {
            let [r, g, b, a] = rgba.get_pixel(x, y).0;
            image::Rgb([over_white(r, a), over_white(g, a), over_white(b, a)])
        },
    ))
}

/// Longest side an image document may have.
const MAX_IMAGE_SIDE: u32 = 16_384;
/// Decoded pixels an image document may have: 64 MP — an 8k×8k scan, or a
/// 600 dpi A3 page (7016×9921 ≈ 70 MP is just over; 400 dpi A3 fits). Ordinary
/// screenshots and phone photos (12–50 MP) fit with room to spare.
const MAX_IMAGE_PIXELS: u64 = 64 * 1024 * 1024;
/// Decoded bytes, in the decoder's own format, an image may take: 256 MiB,
/// which is 64 MP of RGBA8. With the RGB copy made for recognition the peak is
/// under ~450 MiB for the very largest image allowed, ~175 MiB for a
/// 5000×5000 RGBA screenshot — the old 64 MiB cap refused that screenshot.
/// 16-bit images count double, so a 16-bit RGBA image is held to 32 MP.
const MAX_DECODED_BYTES: u64 = 256 * 1024 * 1024;

fn check_decode_budget((w, h): (u32, u32), total_bytes: u64) -> Result<(), String> {
    let pixels = u64::from(w) * u64::from(h);
    if pixels > MAX_IMAGE_PIXELS || total_bytes > MAX_DECODED_BYTES {
        return Err(format!(
            "image could not be decoded: {w}×{h} ({total_bytes} bytes decoded) is larger than local OCR reads \
             (max {MAX_IMAGE_PIXELS} pixels, {MAX_DECODED_BYTES} bytes)"
        ));
    }
    Ok(())
}

/// Mean line confidence at which a page counts as read the right way up.
const WELL_READ: f32 = 0.8;
/// Minimum characters required before early-breaking orientation retries.
const MIN_EARLY_BREAK_CHARS: usize = 10;

fn char_count(page: &OcrPageOut) -> usize {
    page.lines.iter().map(|l| l.text.chars().count()).sum()
}

/// Characters read, weighted by confidence: which orientation read best.
fn score(page: &OcrPageOut) -> f32 {
    page.lines
        .iter()
        .map(|l| l.confidence * l.text.chars().count() as f32)
        .sum()
}

/// Fast strided variance check to avoid running 3 extra rotation + ONNX passes
/// on blank/solid-color pages that yielded zero lines at 0° (41.0/42.0).
/// Uses the median of 5 interior/corner probe pixels as background so a dark
/// scanner bezel at `(0, 0)` never defeats blank-page detection.
fn is_effectively_blank(page: &RenderedPage) -> bool {
    let bpp = page.format().bytes_per_pixel();
    if bpp != 3 || page.width() == 0 || page.height() == 0 {
        return false;
    }
    let pixels = page.pixels();
    let stride = page.stride();
    let w = page.width() as usize;
    let h = page.height() as usize;
    let px = |x: usize, y: usize| -> (u8, u8, u8) {
        let row = &pixels[y * stride..];
        let off = x * 3;
        (row[off], row[off + 1], row[off + 2])
    };
    let probes = [
        px(w / 8, h / 8),
        px(w.saturating_sub(1).min((w * 7) / 8), h / 8),
        px(w / 8, h.saturating_sub(1).min((h * 7) / 8)),
        px(
            w.saturating_sub(1).min((w * 7) / 8),
            h.saturating_sub(1).min((h * 7) / 8),
        ),
        px(w / 2, h / 2),
    ];
    let median = |mut vals: [u8; 5]| {
        vals.sort_unstable();
        vals[2]
    };
    let bg = (
        median([
            probes[0].0,
            probes[1].0,
            probes[2].0,
            probes[3].0,
            probes[4].0,
        ]),
        median([
            probes[0].1,
            probes[1].1,
            probes[2].1,
            probes[3].1,
            probes[4].1,
        ]),
        median([
            probes[0].2,
            probes[1].2,
            probes[2].2,
            probes[3].2,
            probes[4].2,
        ]),
    );
    let step_x = (w / 48).max(1);
    let step_y = (h / 48).max(1);
    let mut sampled = 0usize;
    let mut ink = 0usize;
    for y in (0..h).step_by(step_y) {
        let row = &pixels[y * stride..];
        for x in (0..w).step_by(step_x) {
            let off = x * 3;
            sampled += 1;
            if row[off].abs_diff(bg.0) > 24
                || row[off + 1].abs_diff(bg.1) > 24
                || row[off + 2].abs_diff(bg.2) > 24
            {
                ink += 1;
            }
        }
    }
    sampled > 0 && ink * 2000 < sampled
}

fn needs_orientation_retry(page: &RenderedPage, initial: &OcrPageOut) -> bool {
    if initial.confidence >= WELL_READ && char_count(initial) >= MIN_EARLY_BREAK_CHARS {
        return false;
    }
    if initial.lines.is_empty() && is_effectively_blank(page) {
        return false;
    }
    true
}

/// `page` turned clockwise by `quarter` quarter-turns, with a transform that
/// still maps its pixels to the same PDF points.
fn turn(page: &RenderedPage, quarter: u8) -> Result<RenderedPage, String> {
    let (w, h) = (page.width(), page.height());
    let bpp = page.format().bytes_per_pixel();
    if bpp != 3 {
        return Err("only RGB pages can be turned".into());
    }
    // Repack without row padding, then turn.
    let mut tight = Vec::with_capacity((w * h) as usize * 3);
    for row in page.pixels().chunks(page.stride()).take(h as usize) {
        tight.extend_from_slice(&row[..(w as usize) * 3]);
    }
    let img = image::RgbImage::from_raw(w, h, tight).ok_or("page buffer has the wrong size")?;
    let img = match quarter {
        1 => image::imageops::rotate90(&img),
        2 => image::imageops::rotate180(&img),
        _ => image::imageops::rotate270(&img),
    };
    let (nw, nh) = img.dimensions();
    let (wf, hf) = (f64::from(w), f64::from(h));
    // Where the new bitmap's corners (0,0), (nw,0), (0,nh) were in the old one.
    let [o, x, y] = match quarter {
        1 => [(0.0, hf), (0.0, 0.0), (wf, hf)],
        2 => [(wf, hf), (0.0, hf), (wf, 0.0)],
        _ => [(wf, 0.0), (wf, hf), (0.0, 0.0)],
    };
    let t = page.transform();
    let at = |(px, py): (f64, f64)| {
        let p = t.pixel_to_page(px, py);
        (f64::from(p.x), f64::from(p.y))
    };
    let transform = PageTransform::from_corners(nw, nh, at(o), at(x), at(y))
        .ok_or("turned page has no area")?;
    RenderedPage::new(
        page.page(),
        page.page_width(),
        page.page_height(),
        nw,
        nh,
        (nw as usize) * 3,
        RenderPixelFormat::Rgb8,
        img.into_raw(),
        transform,
    )
    .map_err(|e| format!("turned page could not be prepared: {e}"))
}

// Held in Tauri state behind a Mutex, which needs the engine to be Send.
const _: fn() = || {
    fn send<T: Send>() {}
    send::<NativeOcr>();
};

/// The affine coefficients of a bitmap→PDF transform, read off three points.
fn coefficients(t: &PageTransform) -> [f64; 6] {
    let o = t.pixel_to_page(0.0, 0.0);
    let x = t.pixel_to_page(1.0, 0.0);
    let y = t.pixel_to_page(0.0, 1.0);
    let (e, f) = (f64::from(o.x), f64::from(o.y));
    [
        f64::from(x.x) - e,
        f64::from(y.x) - e,
        f64::from(x.y) - f,
        f64::from(y.y) - f,
        e,
        f,
    ]
}

/// Bundled resources as laid out under a resource directory:
/// `ocr/models/`, `ocr/<onnxruntime library>`, `ocr/<pdfium library>`.
pub fn bundled_paths(resource_dir: &Path) -> OcrPaths {
    paths_in(&resource_dir.join("ocr"))
}

/// The runtime pieces laid out in one directory, as in the bundle's `ocr/`.
pub fn paths_in(dir: &Path) -> OcrPaths {
    #[cfg(target_os = "windows")]
    let (ort, pdfium) = ("onnxruntime.dll", "pdfium.dll");
    #[cfg(target_os = "macos")]
    let (ort, pdfium) = ("libonnxruntime.dylib", "libpdfium.dylib");
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let (ort, pdfium) = ("libonnxruntime.so", "libpdfium.so");
    OcrPaths {
        models: dir.join("models"),
        onnxruntime: dir.join(ort),
        pdfium: dir.join(pdfium),
    }
}

/// A cheap stamp of the runtime files (length and modification time of each,
/// and of the model directory's entries): a remembered load failure is retried
/// as soon as this changes, e.g. after `npm run ocr:fetch` in development.
pub fn assets_stamp(paths: &OcrPaths) -> String {
    let stamp = |p: &Path| {
        std::fs::metadata(p).map_or_else(
            |_| "-".to_string(),
            |m| {
                let t = m
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0, |d| d.as_nanos());
                format!("{}@{t}", m.len())
            },
        )
    };
    let mut models: Vec<String> = std::fs::read_dir(&paths.models)
        .map(|rd| {
            rd.filter_map(Result::ok)
                .map(|e| format!("{}={}", e.file_name().to_string_lossy(), stamp(&e.path())))
                .collect()
        })
        .unwrap_or_default();
    models.sort();
    format!(
        "{}|{}|{}",
        stamp(&paths.pdfium),
        stamp(&paths.onnxruntime),
        models.join(",")
    )
}

/// The last document `renderable` saw: its `(length, content digest)` and the
/// repaired bytes for it (None when it needed no repair).
type RenderableMemo = Option<(usize, u64, Option<Arc<Vec<u8>>>)>;

static LAST_RENDERABLE: Mutex<RenderableMemo> = Mutex::new(None);

/// Fast full-content digest (u64 word-wise mixing over every byte) so
/// same-length edits anywhere inside a PDF invalidate the repaired-bytes cache
/// without paying SipHash's byte-by-byte overhead (41.0).
fn full_content_key(bytes: &[u8]) -> (usize, u64) {
    const P1: u64 = 0x9E37_79B1_85EB_CA87;
    const P2: u64 = 0xC2B2_AE3D_27D4_EB4F;
    let mut h = (bytes.len() as u64).wrapping_mul(P1) ^ P2;
    let mut chunks = bytes.chunks_exact(8);
    for c in &mut chunks {
        let word = u64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]);
        h ^= word.wrapping_mul(P2);
        h = h.rotate_left(27).wrapping_mul(P1);
    }
    for &b in chunks.remainder() {
        h ^= (b as u64).wrapping_mul(P2);
        h = h.rotate_left(11).wrapping_mul(P1);
    }
    h ^= h >> 33;
    h = h.wrapping_mul(0xFF51_AFD7_ED55_8CCD);
    h ^= h >> 33;
    (bytes.len(), h)
}

/// Release the cached repaired PDF snapshot (including any decrypted password-protected
/// PDF bytes) when a document is closed (41.0).
pub fn clear_renderable_cache() {
    if let Ok(mut last) = LAST_RENDERABLE.lock() {
        *last = None;
    }
}

/// The bytes PDFium should render for OCR (v35): the document with pdf-inspector's
/// zero-area form `/BBox` repair applied, when one of its forms needs it.
fn renderable(bytes: &[u8]) -> Option<Arc<Vec<u8>>> {
    let key = full_content_key(bytes);
    if let Ok(last) = LAST_RENDERABLE.lock() {
        if let Some((len, hash, repaired)) = last.as_ref() {
            if (*len, *hash) == key {
                return repaired.clone();
            }
        }
    }
    let repaired = pdf_inspector::widen_degenerate_form_bboxes_mem(bytes)
        .ok()
        .flatten()
        .map(Arc::new);
    if let Ok(mut last) = LAST_RENDERABLE.lock() {
        *last = Some((key.0, key.1, repaired.clone()));
    }
    repaired
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Guard holding the shared test OCR engine and a read lock on `PDF_CACHE_TESTS`
    /// so the OCR tests load ONNX Runtime + PP-OCRv6 once instead of per-test and
    /// never allocate ~1 GiB concurrently while `robustness_tests` measures process RSS.
    struct TestOcr {
        guard: std::sync::MutexGuard<'static, NativeOcr>,
        _cache: std::sync::RwLockReadGuard<'static, ()>,
    }

    impl std::ops::Deref for TestOcr {
        type Target = NativeOcr;
        fn deref(&self) -> &NativeOcr {
            &self.guard
        }
    }

    /// Runtime pieces for these tests: a directory laid out like the bundle's
    /// `ocr/` (`models/`, the ONNX Runtime and PDFium libraries). Tests that
    /// need it are skipped, with a note, when `PAGEWISE_OCR_ASSETS` is unset.
    fn assets() -> Option<TestOcr> {
        static ENGINE: std::sync::OnceLock<Option<Mutex<NativeOcr>>> = std::sync::OnceLock::new();
        let cache = crate::inspect::tests::shared_cache();
        let engine = ENGINE.get_or_init(|| {
            let dir = std::env::var_os("PAGEWISE_OCR_ASSETS")?;
            Some(Mutex::new(
                NativeOcr::load(&paths_in(Path::new(&dir)))
                    .expect("PAGEWISE_OCR_ASSETS is set but the OCR runtime did not load"),
            ))
        });
        let guard = engine.as_ref()?.lock().unwrap_or_else(|e| e.into_inner());
        Some(TestOcr {
            guard,
            _cache: cache,
        })
    }

    fn fixture_path(name: &str) -> String {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        [
            dir.join("tests/fixtures"),
            dir.join("../../src-tauri/tests/fixtures"),
        ]
        .into_iter()
        .map(|base| base.join(name))
        .find(|p| p.exists())
        .unwrap_or_else(|| panic!("fixture {name} not found"))
        .to_string_lossy()
        .into_owned()
    }

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(fixture_path(name)).unwrap()
    }

    fn to_pdf(page: &OcrPageOut, x: f32, y: f32) -> (f64, f64) {
        let [a, b, c, d, e, f] = page.to_pdf;
        let (x, y) = (f64::from(x), f64::from(y));
        (a * x + b * y + e, c * x + d * y + f)
    }

    /// The box of the first line containing `needle` (or, with a trailing
    /// `$`, ending with it), in PDF space.
    fn pdf_box(page: &OcrPageOut, needle: &str) -> (f64, f64, f64, f64) {
        let hit = |t: &str| match needle.strip_suffix('$') {
            Some(end) => t.trim_end().ends_with(end),
            None => t.contains(needle),
        };
        let line = page.lines.iter().find(|l| hit(&l.text)).unwrap_or_else(|| {
            panic!(
                "no line with {needle:?} in {:?}",
                page.lines.iter().map(|l| &l.text).collect::<Vec<_>>()
            )
        });
        let pts: Vec<(f64, f64)> = line.quad.iter().map(|p| to_pdf(page, p[0], p[1])).collect();
        let xs = pts.iter().map(|p| p.0);
        let ys = pts.iter().map(|p| p.1);
        (
            xs.clone().fold(f64::MAX, f64::min),
            ys.clone().fold(f64::MAX, f64::min),
            xs.fold(f64::MIN, f64::max),
            ys.fold(f64::MIN, f64::max),
        )
    }

    /// A JPEG whose EXIF says "rotate 90° clockwise to display" (orientation 6)
    /// is read in the frame the preview shows, not the stored one.
    #[test]
    fn images_are_decoded_as_displayed_exif_orientation() {
        // Stored 3 wide × 2 high, left half black, right half white.
        let stored = image::RgbImage::from_fn(3, 2, |x, _| {
            if x == 0 {
                image::Rgb([0, 0, 0])
            } else {
                image::Rgb([255, 255, 255])
            }
        });
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 100)
            .encode_image(&stored)
            .unwrap();
        // APP1 Exif segment, big-endian TIFF, one IFD entry: Orientation (0x0112) = 6.
        let exif: [u8; 34] = [
            0xFF, 0xE1, 0x00, 0x20, b'E', b'x', b'i', b'f', 0, 0, b'M', b'M', 0x00, 0x2A, 0, 0, 0,
            8, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0, 0, 0, 1, 0x00, 0x06, 0x00, 0x00, 0, 0,
        ];
        let mut with_exif = jpeg[..2].to_vec();
        with_exif.extend_from_slice(&exif);
        with_exif.extend_from_slice(&jpeg[2..]);
        let shown = decode_for_display(&with_exif).unwrap();
        assert_eq!(shown.dimensions(), (2, 3), "turned to its display size");
        // Rotated clockwise: the stored left column becomes the top row.
        assert!(
            shown.get_pixel(0, 0).0[0] < 64 && shown.get_pixel(1, 0).0[0] < 64,
            "top row is the dark stored column"
        );
        assert!(shown.get_pixel(0, 2).0[0] > 192, "bottom row is light");
    }

    /// A JPEG whose header declares 16000×16000 (within the side limit) is
    /// refused before decoding: ~768 MiB of RGB that `max_alloc` never saw.
    #[test]
    fn a_jpeg_bomb_is_refused_before_it_is_decoded() {
        let img = image::RgbImage::from_pixel(16, 16, image::Rgb([200, 10, 10]));
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut jpeg)
            .encode_image(&img)
            .unwrap();
        assert!(decode_for_display(&jpeg).is_ok());
        // SOF0: FF C0, length (2), precision (1), height (2), width (2).
        let sof = jpeg
            .windows(2)
            .position(|w| w == [0xFF, 0xC0])
            .expect("baseline JPEG");
        jpeg[sof + 5..sof + 7].copy_from_slice(&16_000u16.to_be_bytes());
        jpeg[sof + 7..sof + 9].copy_from_slice(&16_000u16.to_be_bytes());
        let started = std::time::Instant::now();
        let err = decode_for_display(&jpeg).unwrap_err();
        assert!(err.contains("larger than local OCR reads"), "{err}");
        assert!(
            started.elapsed() < std::time::Duration::from_secs(2),
            "refused without decoding"
        );
    }

    #[test]
    fn ordinary_large_screenshots_fit_the_decode_budget() {
        // 5000×5000 RGBA screenshot: 100 MB decoded — refused by the old 64 MiB cap.
        assert!(check_decode_budget((5000, 5000), 5000 * 5000 * 4).is_ok());
        // 600 dpi A4 RGB scan.
        assert!(check_decode_budget((4961, 7016), 4961 * 7016 * 3).is_ok());
        assert!(
            check_decode_budget((9000, 9000), 9000 * 9000).is_err(),
            "over the pixel cap"
        );
        assert!(
            check_decode_budget((8000, 8000), 8000 * 8000 * 8).is_err(),
            "16-bit RGBA over the byte cap"
        );
    }

    /// Transparent pixels read as the white page under them, whatever their stored colour.
    #[test]
    fn transparent_images_are_composited_onto_white() {
        let img = image::RgbaImage::from_fn(2, 1, |x, _| {
            if x == 0 {
                image::Rgba([0, 0, 0, 255])
            } else {
                image::Rgba([0, 0, 0, 0])
            }
        });
        let mut png = std::io::Cursor::new(Vec::new());
        img.write_to(&mut png, image::ImageFormat::Png).unwrap();
        let shown = decode_for_display(png.get_ref()).unwrap();
        assert_eq!(shown.get_pixel(0, 0).0, [0, 0, 0], "opaque ink stays");
        assert_eq!(
            shown.get_pixel(1, 0).0,
            [255, 255, 255],
            "transparent black is white paper"
        );
    }

    /// A turned page shows the same pixel at the same PDF point.
    #[test]
    fn turning_keeps_every_pixel_on_its_pdf_point() {
        let (w, h) = (5u32, 3u32);
        let pixels: Vec<u8> = (0..w * h).flat_map(|i| [i as u8, 0, 0]).collect();
        let t =
            PageTransform::from_corners(w, h, (100.0, 50.0), (110.0, 50.0), (100.0, 44.0)).unwrap();
        let page = RenderedPage::new(
            1,
            10.0,
            6.0,
            w,
            h,
            (w * 3) as usize,
            RenderPixelFormat::Rgb8,
            pixels.clone(),
            t,
        )
        .unwrap();
        for quarter in 1..=3u8 {
            let turned = turn(&page, quarter).unwrap();
            for ny in 0..turned.height() {
                for nx in 0..turned.width() {
                    let p = turned
                        .transform()
                        .pixel_to_page(f64::from(nx) + 0.5, f64::from(ny) + 0.5);
                    let (ox, oy) = t.page_to_pixel(f64::from(p.x), f64::from(p.y));
                    let old = pixels[((oy.floor() as u32) * w + ox.floor() as u32) as usize * 3];
                    let new = turned.pixels()[((ny * turned.width() + nx) * 3) as usize];
                    assert_eq!(new, old, "quarter {quarter}, pixel ({nx}, {ny})");
                }
            }
        }
    }

    /// A cropped region shows the same pixel at the same PDF point, and holds the region.
    #[test]
    fn a_crop_keeps_every_pixel_on_its_pdf_point() {
        let (w, h) = (40u32, 30u32);
        let pixels: Vec<u8> = (0..w * h)
            .flat_map(|i| [(i % 251) as u8, (i / 251) as u8, 0])
            .collect();
        // 2 px per point; the page's top-left pixel is PDF (100, 50).
        let t =
            PageTransform::from_corners(w, h, (100.0, 50.0), (120.0, 50.0), (100.0, 35.0)).unwrap();
        let page = RenderedPage::new(
            1,
            20.0,
            15.0,
            w,
            h,
            (w * 3) as usize,
            RenderPixelFormat::Rgb8,
            pixels.clone(),
            t,
        )
        .unwrap();
        let region = crop(&page, [105.0, 40.0, 4.0, 3.0]).unwrap();
        // 8×6 px of region plus 4 px of margin on each side.
        assert_eq!((region.width(), region.height()), (16, 14));
        for ny in 0..region.height() {
            for nx in 0..region.width() {
                let p = region
                    .transform()
                    .pixel_to_page(f64::from(nx) + 0.5, f64::from(ny) + 0.5);
                let (ox, oy) = t.page_to_pixel(f64::from(p.x), f64::from(p.y));
                let i = ((oy.floor() as u32) * w + ox.floor() as u32) as usize * 3;
                let j = ((ny * region.width() + nx) * 3) as usize;
                assert_eq!(
                    &region.pixels()[j..j + 2],
                    &pixels[i..i + 2],
                    "pixel ({nx}, {ny})"
                );
            }
        }
        // Clamped at the page edge; nothing left when the region is off the page.
        assert_eq!(
            crop(&page, [95.0, 30.0, 10.0, 10.0])
                .unwrap()
                .transform()
                .pixel_to_page(0.0, 0.0)
                .x,
            100.0
        );
        assert!(crop(&page, [300.0, 300.0, 5.0, 5.0]).is_err());
    }

    /// A region reads only what is inside it, in the page's PDF space.
    #[test]
    fn a_region_reads_only_its_own_words() {
        let Some(ocr) = assets() else {
            return eprintln!("skipped: PAGEWISE_OCR_ASSETS not set");
        };
        let bytes = fixture("cropped.pdf");
        let page = &ocr.pdf_pages(&bytes, &[1], 200.0).unwrap()[0];
        let (x0, y0, x1, y1) = pdf_box(page, "Marker");
        let region = ocr
            .pdf_region(
                &bytes,
                1,
                [x0 - 2.0, y0 - 2.0, x1 - x0 + 4.0, y1 - y0 + 4.0],
                400.0,
            )
            .unwrap();
        assert!(region
            .lines
            .iter()
            .all(|l| page.lines.iter().any(|p| p.text.contains(l.text.trim()))));
        let (rx0, ry0, _, _) = pdf_box(&region, "Marker");
        assert!(
            (rx0 - x0).abs() < 3.0 && (ry0 - y0).abs() < 3.0,
            "region box ({rx0}, {ry0}) vs page box ({x0}, {y0})"
        );
    }

    #[test]
    fn coefficients_reproduce_the_transform() {
        let t = PageTransform::from_corners(200, 100, (10.0, 90.0), (110.0, 90.0), (10.0, 40.0))
            .unwrap();
        let [a, b, c, d, e, f] = coefficients(&t);
        let p = t.pixel_to_page(37.0, 21.0);
        assert!((a * 37.0 + b * 21.0 + e - f64::from(p.x)).abs() < 1e-3);
        assert!((c * 37.0 + d * 21.0 + f - f64::from(p.y)).abs() < 1e-3);
    }

    /// OCR boxes land where the text layer says the words are: absolute user
    /// space on a cropped page, the frame every highlight is drawn in.
    #[test]
    fn recognised_text_lands_in_absolute_user_space_on_a_cropped_page() {
        let Some(ocr) = assets() else {
            return eprintln!("skipped: PAGEWISE_OCR_ASSETS not set");
        };
        let page = &ocr.pdf_pages(&fixture("cropped.pdf"), &[1], 200.0).unwrap()[0];
        let (x0, y0, _, y1) = pdf_box(page, "Marker");
        // The text layer puts "Marker text" at x ≈ 150, baseline y ≈ 600.
        assert!((x0 - 150.0).abs() < 4.0, "x0 = {x0}");
        assert!(y0 < 603.0 && y1 > 600.0, "y = {y0}..{y1}");
    }

    /// The same words on every `/Rotate` page: the transform carries the turn.
    #[test]
    fn rotated_pages_read_upright_and_map_back_to_the_text_layer() {
        let Some(ocr) = assets() else {
            return eprintln!("skipped: PAGEWISE_OCR_ASSETS not set");
        };
        let pages = ocr
            .pdf_pages(&fixture("rotated.pdf"), &[1, 2, 3, 4], 150.0)
            .unwrap();
        for page in &pages {
            assert!(
                page.lines.iter().any(|l| l.text.contains("line 1")),
                "page {} lines: {:?}",
                page.page,
                page.lines
                    .iter()
                    .map(|l| &l.text)
                    .take(5)
                    .collect::<Vec<_>>()
            );
            assert!(
                page.confidence > 0.5,
                "page {} confidence {}",
                page.page,
                page.confidence
            );
        }
        // The text layer's run for "line 1" sits inside the OCR line's box, in PDF space.
        for page in &pages {
            let runs =
                crate::inspect::page_text_items(&fixture_path("rotated.pdf"), page.page).unwrap();
            let run = runs
                .iter()
                .find(|r| r.text.trim_end().ends_with("line 1"))
                .expect("native run");
            let (x0, y0, x1, y1) = pdf_box(page, "line 1$");
            let (cx, cy) = (
                f64::from(run.rect.x + run.rect.width / 2.0),
                f64::from(run.rect.y + run.rect.height / 2.0),
            );
            assert!(
                cx > x0 - 6.0 && cx < x1 + 6.0 && cy > y0 - 6.0 && cy < y1 + 6.0,
                "page {}: run centre ({cx}, {cy}) outside OCR box ({x0}, {y0})–({x1}, {y1})",
                page.page
            );
        }
    }

    /// A page with a text layer and a picture of text in it (a screenshot):
    /// one line of its own words, then the picture.
    fn page_with_picture(jpeg: &[u8], w: u32, h: u32, words: &str) -> Vec<u8> {
        use lopdf::{dictionary, Document, Object, Stream};
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let img = doc.add_object(Stream::new(
            dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => i64::from(w), "Height" => i64::from(h),
                "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8, "Filter" => "DCTDecode" },
            jpeg.to_vec(),
        ));
        let font = doc.add_object(
            dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" },
        );
        let resources = doc.add_object(dictionary! { "XObject" => dictionary! { "Im0" => img }, "Font" => dictionary! { "F1" => font } });
        let (iw, ih) = (540.0, 540.0 * f64::from(h) / f64::from(w));
        let ops = format!(
            "BT /F1 14 Tf 36 740 Td ({words}) Tj ET\nq {iw} 0 0 {ih:.2} 36 {:.2} cm /Im0 Do Q",
            700.0 - ih
        );
        let content = doc.add_object(Stream::new(dictionary! {}, ops.into_bytes()));
        let page = doc.add_object(dictionary! { "Type" => "Page", "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()], "Resources" => resources, "Contents" => content });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(
                dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 },
            ),
        );
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    /// Text inside a figure on a text-layer page (v31 A4), end to end with the
    /// real engine: the extractor reports the picture as a figure, OCR reads
    /// the words in it, and they land inside that figure's box in PDF space —
    /// what the front end keeps (`linesInside`) — while the page's own line
    /// lands outside it.
    #[test]
    fn words_in_a_picture_land_inside_its_figure_box() {
        let Some(ocr) = assets() else {
            return eprintln!("skipped: PAGEWISE_OCR_ASSETS not set");
        };
        // The picture: a rendered page of text, as a screenshot would be.
        let p = &ocr
            .renderer
            .render_pages(
                &fixture("text-simple.pdf"),
                &[1],
                None,
                &RenderOptions::new().dpi(150.0),
            )
            .unwrap()[0];
        let mut tight = Vec::new();
        for row in p.pixels().chunks(p.stride()).take(p.height() as usize) {
            tight.extend_from_slice(&row[..(p.width() as usize) * 3]);
        }
        let img = image::RgbImage::from_raw(p.width(), p.height(), tight).unwrap();
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 92)
            .encode_image(&img)
            .unwrap();
        let pdf = page_with_picture(
            &jpeg,
            p.width(),
            p.height(),
            "Quarterly summary above the screenshot",
        );

        let dir = std::env::temp_dir().join(format!("pagewise-figure-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("picture.pdf");
        std::fs::write(&file, &pdf).unwrap();
        let model = crate::inspect::open_document(file.to_str().unwrap()).unwrap();
        let fig = model
            .figures
            .iter()
            .find(|f| f.page == 1)
            .expect("the picture is reported as a figure");
        let (fx0, fy0) = (f64::from(fig.rect.x), f64::from(fig.rect.y));
        let (fx1, fy1) = (
            fx0 + f64::from(fig.rect.width),
            fy0 + f64::from(fig.rect.height),
        );
        let inside = |l: &OcrLine, page: &OcrPageOut| {
            let (cx, cy) = (
                l.quad.iter().map(|q| q[0]).sum::<f32>() / 4.0,
                l.quad.iter().map(|q| q[1]).sum::<f32>() / 4.0,
            );
            let (x, y) = to_pdf(page, cx, cy);
            x >= fx0 && x <= fx1 && y >= fy0 && y <= fy1
        };

        let page = &ocr.pdf_pages(&pdf, &[1], 300.0).unwrap()[0];
        let own = page
            .lines
            .iter()
            .find(|l| l.text.contains("Quarterly"))
            .expect("the page's own line is read");
        assert!(
            !inside(own, page),
            "the page's own line is outside the figure"
        );
        let pictured: Vec<&str> = page
            .lines
            .iter()
            .filter(|l| inside(l, page))
            .map(|l| l.text.as_str())
            .collect();
        let source = &ocr
            .pdf_pages(&fixture("text-simple.pdf"), &[1], 150.0)
            .unwrap()[0];
        let expected = source
            .lines
            .iter()
            .filter(|l| l.text.split_whitespace().count() >= 3)
            .count();
        let read = source
            .lines
            .iter()
            .filter(|l| {
                l.text.split_whitespace().count() >= 3 && pictured.contains(&l.text.as_str())
            })
            .count();
        assert!(
            expected > 0 && read * 10 >= expected * 9,
            "read {read} of {expected} pictured lines: {pictured:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_standalone_image_is_read_in_its_own_pixel_frame() {
        let Some(ocr) = assets() else {
            return eprintln!("skipped: PAGEWISE_OCR_ASSETS not set");
        };
        let rendered = &ocr
            .pdf_pages(&fixture("text-simple.pdf"), &[1], 150.0)
            .unwrap()[0];
        assert!(!rendered.lines.is_empty());
        // Render the same page to PNG via PDFium, then read it as an image.
        let png = ocr
            .renderer
            .render_pages(
                &fixture("text-simple.pdf"),
                &[1],
                None,
                &RenderOptions::new().dpi(150.0),
            )
            .unwrap();
        let p = &png[0];
        let img = image::RgbImage::from_raw(p.width(), p.height(), p.pixels().to_vec()).unwrap();
        let mut buf = std::io::Cursor::new(Vec::new());
        img.write_to(&mut buf, image::ImageFormat::Png).unwrap();
        let page = ocr.image(buf.get_ref()).unwrap();
        assert_eq!(page.lines.len(), rendered.lines.len());
        // One unit per pixel, y up: the top-left pixel maps to (0, height).
        assert_eq!(to_pdf(&page, 0.0, 0.0), (0.0, f64::from(page.height)));
    }

    /// A page drawn through a form whose `/BBox` has no area: PDFium paints it
    /// blank unless the box is widened first (v35, `renderable`).
    fn degenerate_form_pdf() -> Vec<u8> {
        use lopdf::{dictionary, Document, Object, Stream};
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font = doc.add_object(
            dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" },
        );
        let form = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject", "Subtype" => "Form",
                "BBox" => vec![0.into(), 0.into(), 0.into(), 0.into()],
                "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
            },
            b"BT /F1 48 Tf 72 600 Td (BLANK BOX 4217) Tj ET".to_vec(),
        ));
        let content = doc.add_object(Stream::new(
            dictionary! {},
            b"q 0 0 612 792 re W n /Fm1 Do Q".to_vec(),
        ));
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Contents" => content,
            "Resources" => dictionary! { "XObject" => dictionary! { "Fm1" => form } },
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(
                dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 },
            ),
        );
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[test]
    fn a_zero_area_form_box_is_widened_before_rendering() {
        let bytes = degenerate_form_pdf();
        assert!(
            renderable(&bytes).is_some(),
            "the degenerate form needs the repair"
        );
        let plain = std::fs::read(fixture_path("text-simple.pdf")).unwrap();
        assert!(
            renderable(&plain).is_none(),
            "an ordinary file is rendered as it is"
        );
        let Some(ocr) = assets() else {
            eprintln!("skipped the OCR half: PAGEWISE_OCR_ASSETS is unset");
            return;
        };
        let read = ocr.pdf_pages(&bytes, &[1], 150.0).unwrap();
        let text: String = read[0]
            .lines
            .iter()
            .map(|l| l.text.clone())
            .collect::<Vec<_>>()
            .join(" ");
        assert!(text.contains("4217"), "OCR read: {text:?}");
    }

    #[test]
    fn full_content_key_detects_mid_buffer_same_length_edit() {
        let a = vec![0x42u8; 32 * 1024];
        let mut b = a.clone();
        b[7777] ^= 0x01;
        assert_ne!(full_content_key(&a), full_content_key(&b));
    }
}
