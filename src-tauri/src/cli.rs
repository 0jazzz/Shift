use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use crate::conversion_graph::ConversionGraph;
use crate::engine::{convert_task, ConversionTask};

pub fn print_help() {
    println!("SHIFT — Universal Local File Converter (GUI + Headless CLI)");
    println!();
    println!("USAGE:");
    println!("  Shift                                         Launch the desktop GUI");
    println!("  Shift --background                            Start Shift hidden in the system tray");
    println!("  Shift <file...> to <format> [-o DIR] [-p P]   Convert one or more files directly (headless)");
    println!("  Shift convert <file> <format> [-o DIR] [-p P] Convert a file directly (headless)");
    println!("  Shift test                                    Run full engine & conversion self-test suite");
    println!("  Shift check                                   Check status & versions of all conversion engines");
    println!("  Shift download <engine|all>                   Download/repair an engine (ffmpeg, exiftool, pandoc, xpdf, imagemagick)");
    println!("  Shift formats <ext>                           List supported target formats for an extension");
    println!("  Shift info <file>                             Inspect file metadata via ExifTool / FFprobe");
    println!();
    println!("OPTIONS:");
    println!("  -o, --output <DIR>            Output directory");
    println!("  -p, --preset <PRESET>         Quality preset: high | balanced | compact (default: balanced)");
    println!();
    println!("EXAMPLES:");
    println!("  Shift image.png to jpg");
    println!("  Shift *.png to webp -p compact -o ~/Pictures");
    println!("  Shift report.docx to pdf");
    println!("  Shift recording.mp4 to mp3");
    println!("  Shift test");
}

fn default_output_dir_for(input: &Path, target_format: &str) -> PathBuf {
    if let Some(parent) = input.parent() {
        if !parent.as_os_str().is_empty() {
            return parent.to_path_buf();
        }
    }
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        let base = PathBuf::from(home).join("Converted Files");
        let sub = match target_format.to_ascii_lowercase().as_str() {
            "mp4" | "mkv" | "avi" | "mov" | "webm" | "wmv" | "flv" => "Videos",
            "mp3" | "wav" | "flac" | "aac" | "ogg" | "m4a" => "Audio",
            "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "tiff" | "tif" | "ico" | "avif" => {
                "Images"
            }
            _ => "Documents",
        };
        return base.join(sub);
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn run_cli_conversion(
    input_str: &str,
    target_str: &str,
    out_dir_opt: Option<&str>,
    preset_opt: Option<&str>,
) -> i32 {
    let input_path = Path::new(input_str);
    if !input_path.exists() {
        eprintln!("[ERROR] Input file not found: {}", input_str);
        return 1;
    }
    let clean_target = target_str
        .trim()
        .trim_start_matches('<')
        .trim_end_matches('>')
        .trim_start_matches('.')
        .to_lowercase();

    let out_dir = out_dir_opt
        .map(PathBuf::from)
        .unwrap_or_else(|| default_output_dir_for(input_path, &clean_target));

    println!(
        "SHIFT :: Converting '{}' -> {} ({}) ...",
        input_path.display(),
        clean_target.to_uppercase(),
        preset_opt.unwrap_or("balanced").to_uppercase()
    );

    let start = Instant::now();
    let task = ConversionTask {
        task_id: "cli-task".into(),
        input_path: input_path.to_string_lossy().into(),
        target_format: clean_target.clone(),
        output_dir: out_dir.to_string_lossy().into(),
        metadata: None,
        gpu_preference: None,
        quality_preset: preset_opt.map(|s| s.to_string()),
    };

    let result = convert_task(
        task,
        Arc::new(|percent| {
            let p = percent.round() as i32;
            if p > 0 && p < 100 && p % 25 == 0 {
                println!("  ... {}%", p);
            }
        }),
    );

    match result {
        Ok(out_path) => {
            let elapsed = start.elapsed().as_millis();
            let size = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
            println!(
                "[DONE] Saved to {} ({} bytes, {} ms)",
                out_path.display(),
                size,
                elapsed
            );
            0
        }
        Err(err) => {
            eprintln!("[ERROR] Conversion failed: {}", err);
            1
        }
    }
}

/// If CLI arguments represent a headless command, execute it and return `Some(exit_code)`.
/// If the app should launch the GUI (normal launch or `--background`), return `None`.
pub fn maybe_handle_cli() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() {
        return None;
    }

    if args
        .iter()
        .all(|a| matches!(a.as_str(), "--background" | "--tray" | "--minimized"))
    {
        return None;
    }

    let first = args[0].as_str();

    match first {
        "-h" | "--help" | "help" => {
            print_help();
            return Some(0);
        }
        "check" | "--check" | "deps" | "--deps" => {
            println!("SHIFT :: Engine & Dependency Check");
            println!("------------------------------------------------------------");
            for dep in crate::check_dependencies_sync() {
                let status = if dep.found { "[OK]     " } else { "[MISSING]" };
                let ver = dep.version.unwrap_or_else(|| "-".into());
                println!("  {} {:<14} {}", status, dep.name, ver);
            }
            return Some(0);
        }
        "test" | "--test" | "selftest" => {
            println!("SHIFT :: Running End-to-End Conversion & Engine Self-Test...");
            println!("------------------------------------------------------------");
            for dep in crate::check_dependencies_sync() {
                let status = if dep.found { "READY  " } else { "MISSING" };
                println!(
                    "  Engine {:<12} : {} ({})",
                    dep.name,
                    status,
                    dep.version.unwrap_or_default()
                );
            }
            println!("------------------------------------------------------------");
            match crate::selftest::run_all_tests() {
                Ok(report) => {
                    println!("Discovered / Prepared Samples:");
                    for sample in &report.discovered_samples {
                        println!("  • {}", sample);
                    }
                    println!("------------------------------------------------------------");
                    for case in &report.results {
                        let badge = if case.passed { "[PASS]" } else { "[FAIL]" };
                        println!(
                            "  {} {:<26} | {:>5} ms | {}",
                            badge, case.name, case.duration_ms, case.detail
                        );
                    }
                    println!("------------------------------------------------------------");
                    println!(
                        "SUMMARY: {}/{} passed ({} failed) in {} ms",
                        report.passed, report.total, report.failed, report.total_duration_ms
                    );
                    return Some(if report.failed == 0 { 0 } else { 1 });
                }
                Err(err) => {
                    eprintln!("[ERROR] Self-test failed to initialize: {}", err);
                    return Some(1);
                }
            }
        }
        "formats" | "--formats" => {
            let Some(ext) = args.get(1) else {
                eprintln!("Usage: Shift formats <extension>");
                return Some(1);
            };
            let clean = ext.trim_start_matches('.').to_lowercase();
            let targets = ConversionGraph::new().get_targets(&clean);
            if targets.is_empty() {
                eprintln!("No supported target formats for '.{}'", clean);
                return Some(1);
            }
            println!(
                "Supported targets for .{}: {}",
                clean,
                targets
                    .into_iter()
                    .map(|t| t.to_uppercase())
                    .collect::<Vec<_>>()
                    .join(", ")
            );
            return Some(0);
        }
        "download" | "--download" => {
            let Some(target) = args.get(1) else {
                eprintln!("Usage: Shift download <ffmpeg|exiftool|pandoc|xpdf|imagemagick|pdf2docx|all>");
                return Some(1);
            };
            let list: Vec<String> = if target.eq_ignore_ascii_case("all") {
                crate::check_dependencies_sync()
                    .into_iter()
                    .filter(|d| !d.found && !matches!(d.name.as_str(), "python" | "pdf2docx"))
                    .map(|d| d.name)
                    .collect()
            } else {
                vec![target.clone()]
            };
            if list.is_empty() {
                println!("All dependencies are already installed.");
                return Some(0);
            }
            let mut code = 0;
            for dep in list {
                println!("Downloading {}...", dep);
                if let Err(e) = crate::downloader::handle_download_dependency(dep.clone()) {
                    eprintln!("  [ERROR] {}: {}", dep, e);
                    code = 1;
                } else {
                    println!("  [OK] {} installed.", dep);
                }
            }
            crate::invalidate_dependency_cache();
            return Some(code);
        }
        "info" | "metadata" | "--info" => {
            let Some(file_arg) = args.get(1) else {
                eprintln!("Usage: Shift info <file>");
                return Some(1);
            };
            let path = match std::fs::canonicalize(file_arg) {
                Ok(p) => p,
                Err(e) => {
                    eprintln!("[ERROR] {}: {}", file_arg, e);
                    return Some(1);
                }
            };
            let meta = if let Some(bin) =
                crate::find_binary(&["exiftool.exe", "exiftool"], &["exiftool"])
            {
                crate::metadata::read_with_exiftool(&path, &bin)
            } else if let Some(bin) = crate::find_binary(&["ffprobe.exe", "ffprobe"], &["ffprobe"])
            {
                crate::metadata::read_with_ffprobe(&path, &bin)
            } else {
                Err("Neither exiftool nor ffprobe found".into())
            };
            match meta {
                Ok(m) => {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&m).unwrap_or_else(|_| format!("{:?}", m))
                    );
                    return Some(0);
                }
                Err(e) => {
                    eprintln!("[ERROR] {}", e);
                    return Some(1);
                }
            }
        }
        "convert" => {
            if args.len() < 3 {
                eprintln!("Usage: Shift convert <input_file> <format> [-o <output_dir>] [-p <preset>]");
                return Some(1);
            }
            let (input, target) = if args.len() >= 4 && args[2].eq_ignore_ascii_case("to") {
                (&args[1], &args[3])
            } else {
                (&args[1], &args[2])
            };
            let out_dir = args
                .windows(2)
                .find(|w| w[0] == "-o" || w[0] == "--output")
                .map(|w| w[1].as_str());
            let preset = args
                .windows(2)
                .find(|w| w[0] == "-p" || w[0] == "--preset")
                .map(|w| w[1].as_str());
            return Some(run_cli_conversion(input, target, out_dir, preset));
        }
        _ => {}
    }

    let out_dir = args
        .windows(2)
        .find(|w| w[0] == "-o" || w[0] == "--output")
        .map(|w| w[1].as_str());
    let preset = args
        .windows(2)
        .find(|w| w[0] == "-p" || w[0] == "--preset")
        .map(|w| w[1].as_str());

    // Natural syntax supporting single or multiple files: `Shift <file1> [file2...] to <format> [-o DIR] [-p PRESET]`
    if let Some(to_idx) = args.iter().rposition(|a| a.eq_ignore_ascii_case("to")) {
        if to_idx >= 1 && to_idx + 1 < args.len() {
            let target = &args[to_idx + 1];
            let inputs = &args[..to_idx];
            let mut exit_code = 0;
            for input in inputs {
                if run_cli_conversion(input, target, out_dir, preset) != 0 {
                    exit_code = 1;
                }
            }
            return Some(exit_code);
        }
    }

    // Two-argument shorthand: `Shift <input_file> <format>`
    if args.len() >= 2 && Path::new(&args[0]).exists() && !args[1].starts_with('-') {
        return Some(run_cli_conversion(&args[0], &args[1], out_dir, preset));
    }

    None
}
