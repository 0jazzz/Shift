use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Instant;

use crate::engine::{convert_task, ConversionTask, Workspace};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TestCaseResult {
    pub name: String,
    pub category: String,
    pub source_file: String,
    pub target_format: String,
    pub passed: bool,
    pub output_bytes: u64,
    pub duration_ms: u64,
    pub detail: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SelfTestReport {
    pub passed: usize,
    pub failed: usize,
    pub total: usize,
    pub total_duration_ms: u64,
    pub discovered_samples: Vec<String>,
    pub results: Vec<TestCaseResult>,
}

fn search_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        roots.push(cwd);
    }
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        let h = PathBuf::from(home);
        for sub in ["Pictures", "Documents", "Music", "Videos", "Downloads"] {
            let dir = h.join(sub);
            if dir.is_dir() {
                roots.push(dir);
            }
        }
    }
    roots
}

fn find_sample_file(extensions: &[&str], min_bytes: u64, max_bytes: u64) -> Option<PathBuf> {
    fn walk(
        dir: &Path,
        depth: usize,
        max_depth: usize,
        extensions: &[&str],
        min_bytes: u64,
        max_bytes: u64,
    ) -> Option<PathBuf> {
        if depth > max_depth {
            return None;
        }
        let entries = fs::read_dir(dir).ok()?;
        let mut subdirs = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if name.starts_with('.')
                || matches!(name, "node_modules" | "target" | "dist" | ".git")
            {
                continue;
            }
            if path.is_file() {
                let ext = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if extensions.iter().any(|wanted| wanted.eq_ignore_ascii_case(&ext)) {
                    if let Ok(meta) = fs::metadata(&path) {
                        let len = meta.len();
                        if len >= min_bytes && len <= max_bytes {
                            return Some(path);
                        }
                    }
                }
            } else if path.is_dir() {
                subdirs.push(path);
            }
        }
        for sub in subdirs {
            if let Some(found) = walk(&sub, depth + 1, max_depth, extensions, min_bytes, max_bytes)
            {
                return Some(found);
            }
        }
        None
    }

    for root in search_roots() {
        if let Some(found) = walk(&root, 0, 2, extensions, min_bytes, max_bytes) {
            return Some(found);
        }
    }
    None
}

fn ensure_samples(work_dir: &Path) -> (PathBuf, PathBuf, PathBuf, PathBuf, PathBuf, PathBuf, Vec<String>) {
    let mut discovered = Vec::new();

    // 1. PNG sample (< 2 MB)
    let png_sample = if let Some(found) = find_sample_file(&["png"], 200, 2_000_000) {
        discovered.push(format!("IMAGE (PNG): {}", found.display()));
        found
    } else {
        let synth = work_dir.join("sample_image.png");
        if let Some(magick) = crate::find_binary(&["magick.exe", "magick", "convert"], &["magick", "convert"]) {
            let _ = Command::new(magick)
                .args(["-size", "320x320", "xc:#334455"])
                .arg(&synth)
                .status();
        }
        discovered.push(format!("IMAGE (PNG): {} (synthesized)", synth.display()));
        synth
    };

    // 2. Audio WAV/MP3 sample (< 1.5 MB)
    let wav_sample = if let Some(found) = find_sample_file(&["wav"], 200, 1_500_000) {
        discovered.push(format!("AUDIO (WAV): {}", found.display()));
        found
    } else {
        let synth = work_dir.join("sample_tone.wav");
        if let Some(ffmpeg) = crate::find_binary(&["ffmpeg.exe", "ffmpeg"], &["ffmpeg"]) {
            let _ = Command::new(ffmpeg)
                .args([
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=440:duration=1",
                    "-y",
                ])
                .arg(&synth)
                .status();
        }
        discovered.push(format!("AUDIO (WAV): {} (synthesized)", synth.display()));
        synth
    };

    // 3. Video MP4 sample — always generate a 1s clip or trim a local video to 1s so tests finish in < 3s
    let mp4_sample = {
        let clip = work_dir.join("sample_video.mp4");
        let local_mp4 = find_sample_file(&["mp4"], 1_000, 4_000_000);
        if let (Some(src), Some(ffmpeg)) = (
            local_mp4,
            crate::find_binary(&["ffmpeg.exe", "ffmpeg"], &["ffmpeg"]),
        ) {
            discovered.push(format!("VIDEO (MP4): {} (1s clip)", src.display()));
            let ok = Command::new(&ffmpeg)
                .args([
                    "-v",
                    "error",
                    "-t",
                    "1",
                    "-i",
                ])
                .arg(&src)
                .args([
                    "-f",
                    "lavfi",
                    "-t",
                    "1",
                    "-i",
                    "sine=frequency=440:duration=1",
                    "-map",
                    "0:v:0",
                    "-map",
                    "1:a:0",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-c:a",
                    "aac",
                    "-shortest",
                    "-y",
                ])
                .arg(&clip)
                .status()
                .is_ok_and(|s| s.success());
            if !ok || !clip.is_file() {
                let _ = Command::new(&ffmpeg)
                    .args([
                        "-v",
                        "error",
                        "-f",
                        "lavfi",
                        "-i",
                        "testsrc=duration=1:size=320x240:rate=15",
                        "-f",
                        "lavfi",
                        "-i",
                        "sine=frequency=440:duration=1",
                        "-pix_fmt",
                        "yuv420p",
                        "-y",
                    ])
                    .arg(&clip)
                    .status();
            }
        } else if let Some(ffmpeg) = crate::find_binary(&["ffmpeg.exe", "ffmpeg"], &["ffmpeg"]) {
            let _ = Command::new(ffmpeg)
                .args([
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc=duration=1:size=320x240:rate=15",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=440:duration=1",
                    "-pix_fmt",
                    "yuv420p",
                    "-y",
                ])
                .arg(&clip)
                .status();
            discovered.push(format!("VIDEO (MP4): {} (synthesized)", clip.display()));
        }
        clip
    };

    // 4. Markdown sample (< 500 KB)
    let md_sample = if let Some(found) = find_sample_file(&["md"], 50, 500_000) {
        discovered.push(format!("DOC (MD): {}", found.display()));
        found
    } else {
        let synth = work_dir.join("sample_notes.md");
        let _ = fs::write(
            &synth,
            "# Shift Test Document\n\nThis is an automated conversion test document.\n\n- Fast\n- Offline\n- Reliable\n",
        );
        discovered.push(format!("DOC (MD): {} (synthesized)", synth.display()));
        synth
    };

    // 5. DOCX sample (< 1.5 MB)
    let docx_sample = if let Some(found) = find_sample_file(&["docx"], 500, 1_500_000) {
        discovered.push(format!("DOC (DOCX): {}", found.display()));
        found
    } else {
        let synth = work_dir.join("sample_doc.docx");
        if let Some(pandoc) = crate::find_binary(&["pandoc.exe", "pandoc"], &["pandoc"]) {
            let _ = Command::new(pandoc)
                .arg(&md_sample)
                .arg("-o")
                .arg(&synth)
                .status();
        }
        discovered.push(format!("DOC (DOCX): {} (synthesized)", synth.display()));
        synth
    };

    // 6. PDF sample (< 1.5 MB)
    let pdf_sample = if let Some(found) = find_sample_file(&["pdf"], 500, 1_500_000) {
        discovered.push(format!("DOC (PDF): {}", found.display()));
        found
    } else {
        let synth = work_dir.join("sample_doc.pdf");
        let _ = convert_task(
            ConversionTask {
                task_id: "synth-pdf".into(),
                input_path: md_sample.to_string_lossy().into(),
                target_format: "pdf".into(),
                output_dir: work_dir.to_string_lossy().into(),
                metadata: None,
                gpu_preference: None,
                quality_preset: None,
            },
            Arc::new(|_| {}),
        )
        .map(|p| {
            let _ = fs::rename(p, &synth);
        });
        discovered.push(format!("DOC (PDF): {} (synthesized)", synth.display()));
        synth
    };

    (
        png_sample,
        wav_sample,
        mp4_sample,
        md_sample,
        docx_sample,
        pdf_sample,
        discovered,
    )
}

fn run_conversion_case(
    name: &str,
    category: &str,
    input: &Path,
    target_format: &str,
    out_dir: &Path,
    metadata: Option<crate::metadata::FileMetadata>,
) -> (TestCaseResult, Option<PathBuf>) {
    let start = Instant::now();
    let source_name = input
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("sample")
        .to_string();

    let orig_meta = fs::metadata(input).ok();
    let orig_len = orig_meta.as_ref().map(|m| m.len()).unwrap_or(0);

    let task = ConversionTask {
        task_id: format!("test-{name}"),
        input_path: input.to_string_lossy().into(),
        target_format: target_format.into(),
        output_dir: out_dir.to_string_lossy().into(),
        metadata,
        gpu_preference: None,
        quality_preset: None,
    };

    match convert_task(task, Arc::new(|_| {})) {
        Ok(out_path) => {
            let duration_ms = start.elapsed().as_millis() as u64;
            let output_bytes = fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
            let after_len = fs::metadata(input).map(|m| m.len()).unwrap_or(0);
            let source_intact = orig_len == after_len;

            if output_bytes > 0 && source_intact {
                (
                    TestCaseResult {
                        name: name.to_string(),
                        category: category.to_string(),
                        source_file: source_name,
                        target_format: target_format.to_uppercase(),
                        passed: true,
                        output_bytes,
                        duration_ms,
                        detail: format!(
                            "Created {} ({} bytes)",
                            out_path
                                .file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or("output"),
                            output_bytes
                        ),
                    },
                    Some(out_path),
                )
            } else {
                (
                    TestCaseResult {
                        name: name.to_string(),
                        category: category.to_string(),
                        source_file: source_name,
                        target_format: target_format.to_uppercase(),
                        passed: false,
                        output_bytes,
                        duration_ms,
                        detail: "Output empty or source file modified".into(),
                    },
                    None,
                )
            }
        }
        Err(err) => (
            TestCaseResult {
                name: name.to_string(),
                category: category.to_string(),
                source_file: source_name,
                target_format: target_format.to_uppercase(),
                passed: false,
                output_bytes: 0,
                duration_ms: start.elapsed().as_millis() as u64,
                detail: err,
            },
            None,
        ),
    }
}

pub fn run_all_tests() -> Result<SelfTestReport, String> {
    let suite_start = Instant::now();
    let workspace = Workspace::new(&std::env::temp_dir())?;
    let out_dir = workspace.0.join("outputs");
    fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;

    let (png_sample, wav_sample, mp4_sample, md_sample, docx_sample, pdf_sample, discovered_samples) =
        ensure_samples(&workspace.0);

    let mut results = Vec::new();

    // 1. Image conversions (ImageMagick)
    let (res_jpg, jpg_path) =
        run_conversion_case("PNG -> JPG", "Image", &png_sample, "jpg", &out_dir, None);
    results.push(res_jpg);

    let (res_jpeg, _) =
        run_conversion_case("PNG -> JPEG", "Image", &png_sample, "jpeg", &out_dir, None);
    results.push(res_jpeg);

    let (res_webp, _) =
        run_conversion_case("PNG -> WEBP", "Image", &png_sample, "webp", &out_dir, None);
    results.push(res_webp);

    let (res_ico, _) =
        run_conversion_case("PNG -> ICO (Auto-Resize)", "Image", &png_sample, "ico", &out_dir, None);
    results.push(res_ico);

    if let Some(ref jpg) = jpg_path {
        let (res_jpg_png, _) =
            run_conversion_case("JPG -> PNG", "Image", jpg, "png", &out_dir, None);
        results.push(res_jpg_png);
    }

    // 2. Audio conversions + metadata injection (FFmpeg + FFprobe)
    let mut audio_meta = crate::metadata::FileMetadata::default();
    audio_meta.title = Some("Shift Verified Track".into());
    audio_meta.artist = Some("Shift Test Suite".into());
    let (res_wav_mp3, mp3_path) = run_conversion_case(
        "WAV -> MP3 (+Metadata)",
        "Audio",
        &wav_sample,
        "mp3",
        &out_dir,
        Some(audio_meta),
    );
    results.push(res_wav_mp3);

    if let Some(ref mp3) = mp3_path {
        let (res_mp3_flac, _) =
            run_conversion_case("MP3 -> FLAC", "Audio", mp3, "flac", &out_dir, None);
        results.push(res_mp3_flac);
    }

    // 3. Video conversions (FFmpeg)
    let (res_mp4_mkv, _) =
        run_conversion_case("MP4 -> MKV", "Video", &mp4_sample, "mkv", &out_dir, None);
    results.push(res_mp4_mkv);

    let (res_mp4_mp3, _) = run_conversion_case(
        "MP4 -> MP3 (Audio Extract)",
        "Video",
        &mp4_sample,
        "mp3",
        &out_dir,
        None,
    );
    results.push(res_mp4_mp3);

    // 4. Document & PDF conversions (Pandoc, WeasyPrint/LibreOffice, Xpdf, Poppler)
    let (res_md_html, _) =
        run_conversion_case("MD -> HTML", "Document", &md_sample, "html", &out_dir, None);
    results.push(res_md_html);

    let (res_md_docx, _) =
        run_conversion_case("MD -> DOCX", "Document", &md_sample, "docx", &out_dir, None);
    results.push(res_md_docx);

    let (res_md_pdf, _) =
        run_conversion_case("MD -> PDF", "Document", &md_sample, "pdf", &out_dir, None);
    results.push(res_md_pdf);

    let (res_docx_pdf, _) =
        run_conversion_case("DOCX -> PDF", "Document", &docx_sample, "pdf", &out_dir, None);
    results.push(res_docx_pdf);

    let (res_docx_txt, _) =
        run_conversion_case("DOCX -> TXT", "Document", &docx_sample, "txt", &out_dir, None);
    results.push(res_docx_txt);

    let (res_pdf_txt, _) =
        run_conversion_case("PDF -> TXT (Xpdf)", "PDF", &pdf_sample, "txt", &out_dir, None);
    results.push(res_pdf_txt);

    let (res_pdf_png, _) =
        run_conversion_case("PDF -> PNG", "PDF", &pdf_sample, "png", &out_dir, None);
    results.push(res_pdf_png);

    let (res_pdf_jpg, _) =
        run_conversion_case("PDF -> JPG", "PDF", &pdf_sample, "jpg", &out_dir, None);
    results.push(res_pdf_jpg);

    let (res_pdf_docx, _) =
        run_conversion_case("PDF -> DOCX", "PDF", &pdf_sample, "docx", &out_dir, None);
    results.push(res_pdf_docx);

    // 5. ExifTool Metadata Round-Trip Verification
    if let Some(ref jpg) = jpg_path {
        let meta_start = Instant::now();
        let exif_result = if let Some(exiftool) =
            crate::find_binary(&["exiftool.exe", "exiftool"], &["exiftool"])
        {
            let mut m = crate::metadata::FileMetadata::default();
            m.title = Some("Shift Exif Test".into());
            m.comment = Some("Verified by Shift Self-Test".into());
            match crate::metadata::write_with_exiftool(jpg, &m, &exiftool)
                .and_then(|_| crate::metadata::read_with_exiftool(jpg, &exiftool))
            {
                Ok(read_back) if read_back.title.as_deref() == Some("Shift Exif Test") => {
                    TestCaseResult {
                        name: "ExifTool Metadata R/W".into(),
                        category: "Metadata".into(),
                        source_file: jpg
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("image.jpg")
                            .into(),
                        target_format: "EXIF".into(),
                        passed: true,
                        output_bytes: fs::metadata(jpg).map(|m| m.len()).unwrap_or(0),
                        duration_ms: meta_start.elapsed().as_millis() as u64,
                        detail: "Wrote & verified Title='Shift Exif Test'".into(),
                    }
                }
                Ok(read_back) => TestCaseResult {
                    name: "ExifTool Metadata R/W".into(),
                    category: "Metadata".into(),
                    source_file: "image.jpg".into(),
                    target_format: "EXIF".into(),
                    passed: false,
                    output_bytes: 0,
                    duration_ms: meta_start.elapsed().as_millis() as u64,
                    detail: format!("Unexpected read-back: {:?}", read_back.title),
                },
                Err(e) => TestCaseResult {
                    name: "ExifTool Metadata R/W".into(),
                    category: "Metadata".into(),
                    source_file: "image.jpg".into(),
                    target_format: "EXIF".into(),
                    passed: false,
                    output_bytes: 0,
                    duration_ms: meta_start.elapsed().as_millis() as u64,
                    detail: e,
                },
            }
        } else {
            TestCaseResult {
                name: "ExifTool Metadata R/W".into(),
                category: "Metadata".into(),
                source_file: "image.jpg".into(),
                target_format: "EXIF".into(),
                passed: false,
                output_bytes: 0,
                duration_ms: 0,
                detail: "ExifTool binary not found".into(),
            }
        };
        results.push(exif_result);
    }

    let passed = results.iter().filter(|r| r.passed).count();
    let total = results.len();
    let failed = total - passed;

    Ok(SelfTestReport {
        passed,
        failed,
        total,
        total_duration_ms: suite_start.elapsed().as_millis() as u64,
        discovered_samples,
        results,
    })
}
