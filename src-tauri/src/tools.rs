use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    collections::{BTreeSet, HashSet},
    fs::File,
    io::{Cursor, Read, Write},
    path::Path,
};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const LIMIT: usize = 4 * 1024 * 1024;

#[tauri::command]
pub async fn run_tool(
    tool: String,
    option: String,
    files: Vec<String>,
    destination: Option<String>,
) -> std::result::Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        execute(&tool, &option, &files, destination.as_deref()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn table(t: &str, delimiter: u8) -> Result<Value> {
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .from_reader(t.as_bytes());
    let keys = reader.headers()?.clone();
    if keys.is_empty()
        || keys.iter().any(|s| s.trim().is_empty())
        || keys.iter().collect::<HashSet<_>>().len() != keys.len()
    {
        return Err("Use unique, nonempty column headings".into());
    }
    let mut rows = vec![];
    for row in reader.records() {
        let row = row?;
        if (rows.len() + 1) * keys.len() > 100000 {
            return Err("Limit of 100,000 cells".into());
        }
        rows.push(Value::Object(
            keys.iter()
                .zip(row.iter())
                .map(|(k, v)| (k.into(), json!(v)))
                .collect(),
        ));
    }
    Ok(Value::Array(rows))
}

fn csv_text(v: Value, delimiter: u8) -> Result<String> {
    let rows = v.as_array().ok_or("Expected an array of objects")?;
    let mut keys = BTreeSet::new();
    for row in rows {
        keys.extend(row.as_object().ok_or("Expected objects")?.keys());
    }
    if keys.is_empty() || keys.len() * rows.len() > 100000 {
        return Err("Provide 1 to 100,000 cells".into());
    }
    let mut out = csv::WriterBuilder::new()
        .delimiter(delimiter)
        .from_writer(vec![]);
    out.write_record(&keys)?;
    for row in rows {
        out.write_record(keys.iter().map(|key| match &row[*key] {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            v => v.to_string(),
        }))?;
    }
    Ok(String::from_utf8(out.into_inner()?)?)
}

fn data_tool(id: &str, t: &str) -> Result<String> {
    let json_input = || serde_json::from_str::<Value>(t);
    Ok(match id {
        "pretty" => serde_json::to_string_pretty(&json_input()?)?,
        "compact" => json_input()?.to_string(),
        "yaml" => serde_yaml_ng::to_string(&json_input()?)?,
        "unyaml" => serde_json::to_string_pretty(&serde_yaml_ng::from_str::<Value>(t)?)?,
        "csv" | "tsv" => {
            serde_json::to_string_pretty(&table(t, if id == "csv" { b',' } else { b'\t' })?)?
        }
        "tocsv" | "totsv" => csv_text(json_input()?, if id == "tocsv" { b',' } else { b'\t' })?,
        "jsonl" => serde_json::to_string_pretty(
            &t.lines()
                .filter(|l| !l.trim().is_empty())
                .map(serde_json::from_str::<Value>)
                .collect::<std::result::Result<Vec<_>, _>>()?,
        )?,
        "tojsonl" => json_input()?
            .as_array()
            .ok_or("Expected an array")?
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n"),
        _ => return Err("Unknown file tool".into()),
    })
}

// Keep each source page tree intact so inherited fonts, sizes and rotations survive.
fn merge(files: &[String]) -> Result<lopdf::Document> {
    use lopdf::{dictionary, Document, Object};
    let mut out = Document::with_version("1.7");
    let root = out.new_object_id();
    let mut kids = vec![];
    let mut count = 0i64;
    for path in files {
        let mut doc = Document::load(path)?;
        if doc.is_encrypted() {
            return Err("Choose unlocked PDFs".into());
        }
        doc.renumber_objects_with(out.max_id + 1);
        let pages = doc.catalog()?.get(b"Pages")?.as_reference()?;
        count += doc.get_pages().len() as i64;
        doc.get_object_mut(pages)?
            .as_dict_mut()?
            .set("Parent", root);
        kids.push(Object::Reference(pages));
        out.max_id = doc.max_id;
        out.objects.extend(doc.objects);
    }
    out.objects.insert(
        root,
        Object::Dictionary(dictionary! {"Type"=>"Pages","Kids"=>kids,"Count"=>count}),
    );
    let catalog = out.add_object(dictionary! {"Type"=>"Catalog","Pages"=>root});
    out.trailer.set("Root", catalog);
    out.prune_objects();
    Ok(out)
}
fn rotate(doc: &mut lopdf::Document, page: lopdf::ObjectId) -> Result<()> {
    let mut id = page;
    let mut angle = 0;
    for _ in 0..100 {
        let dict = doc.get_object(id)?.as_dict()?;
        if let Ok(v) = dict.get(b"Rotate") {
            angle = doc.dereference(v)?.1.as_i64()?;
            break;
        }
        if let Ok(p) = dict.get(b"Parent") {
            id = p.as_reference()?
        } else {
            break;
        }
    }
    doc.get_object_mut(page)?
        .as_dict_mut()?
        .set("Rotate", (angle % 360 + 90) % 360);
    Ok(())
}

fn execute(id: &str, opt: &str, files: &[String], dest: Option<&str>) -> Result<String> {
    if opt.len() > 4096 {
        return Err("Tool settings must fit in 4096 bytes".into());
    }
    let mut buffer = Cursor::new(Vec::new());
    let mut result = String::new();
    if files.is_empty() || files.len() > 512 {
        return Err("Select 1–512 files".into());
    }
    for path in files {
        let meta = std::fs::metadata(path)?;
        if !meta.is_file() {
            return Err("Choose regular files".into());
        }
    }
    if id == "pdfmerge" {
        if files.len() < 2 {
            return Err("Select at least two PDFs".into());
        }
        merge(files)?.save_to(&mut buffer)?;
    } else if id == "zip" {
        let mut total = 0u64;
        for path in files {
            total += std::fs::metadata(path)?.len();
            if total > 256 * 1024 * 1024 {
                return Err("ZIP inputs limited to 256 MiB".into());
            }
        }
        let mut zip = zip::ZipWriter::new(&mut buffer);
        let mut used_names = HashSet::new();
        for path in files {
            let p = Path::new(path);
            let raw_name = p
                .file_name()
                .ok_or("Invalid filename")?
                .to_string_lossy()
                .into_owned();
            let entry_name = if used_names.insert(raw_name.clone()) {
                raw_name
            } else {
                let stem = p
                    .file_stem()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| raw_name.clone());
                let ext = p
                    .extension()
                    .map(|e| format!(".{}", e.to_string_lossy()))
                    .unwrap_or_default();
                let mut n = 2usize;
                loop {
                    let candidate = format!("{stem} ({n}){ext}");
                    if used_names.insert(candidate.clone()) {
                        break candidate;
                    }
                    n += 1;
                }
            };
            zip.start_file(entry_name, zip::write::SimpleFileOptions::default())?;
            std::io::copy(&mut File::open(path)?, &mut zip)?;
        }
        zip.finish()?;
    } else if id.starts_with("img") || id.starts_with("pdf") || id.starts_with("file") {
        let path = files.first().ok_or("Select a file first")?;
        if files.len() != 1 {
            return Err("Choose one file".into());
        }
        if id.starts_with("file") {
            let mut f = File::open(path)?;
            match id {
                "filehash" => {
                    let mut hash = Sha256::new();
                    std::io::copy(&mut f, &mut hash)?;
                    result = hex::encode(hash.finalize())
                }
                "filehex" => {
                    let mut bytes = vec![];
                    let size = f.metadata()?.len();
                    f.take(65536).read_to_end(&mut bytes)?;
                    result = format!("{size} bytes · first {} shown\n\n", bytes.len());
                    for (i, row) in bytes.chunks(16).enumerate() {
                        result.push_str(&format!("{:08X}   {:02X?}\n", i * 16, row));
                    }
                }
                "filezip" => {
                    let zip = zip::ZipArchive::new(f)?;
                    result = zip.file_names().collect::<Vec<_>>().join("\n")
                }
                "file64" => {
                    if f.metadata()?.len() > 3000000 {
                        return Err("Limit of 3 MB".into());
                    }
                    result = STANDARD.encode(std::fs::read(path)?)
                }
                _ => return Err("Unknown file operation".into()),
            }
        } else if id.starts_with("pdf") {
            let mut doc = lopdf::Document::load(path)?;
            if doc.is_encrypted() {
                return Err("Choose an unlocked PDF".into());
            }
            let pages = doc.get_pages();
            match id {
                "pdfinfo" => {
                    result = format!(
                        "PDF {}\n{} pages\n{} objects",
                        doc.version,
                        pages.len(),
                        doc.objects.len()
                    )
                }
                "pdftext" => {
                    result = doc.extract_text(&pages.keys().copied().collect::<Vec<_>>())?
                }
                "pdfcompress" | "pdfsplit" | "pdfrotate" => {
                    if id == "pdfsplit" {
                        let keep = opt
                            .split(',')
                            .map(|p| p.trim().parse::<u32>())
                            .collect::<std::result::Result<Vec<_>, _>>()?;
                        if keep.iter().any(|n| !pages.contains_key(n)) {
                            return Err("Page outside document".into());
                        }
                        doc.delete_pages(
                            &pages
                                .keys()
                                .filter(|p| !keep.contains(p))
                                .copied()
                                .collect::<Vec<_>>(),
                        );
                    }
                    if id == "pdfrotate" {
                        for page in pages.values() {
                            rotate(&mut doc, *page)?;
                        }
                    }
                    doc.prune_objects();
                    doc.compress();
                    doc.save_to(&mut buffer)?;
                }
                _ => return Err("Unknown PDF operation".into()),
            }
        } else {
            let mut reader = image::ImageReader::open(path)?.with_guessed_format()?;
            let mut limits = image::Limits::default();
            limits.max_image_width = Some(16384);
            limits.max_image_height = Some(16384);
            reader.limits(limits);
            let img = reader.decode()?;
            let dims = || -> Result<(u32, u32)> {
                let (w, h) = opt.split_once('x').ok_or("Use width x height")?;
                let w = w.trim().parse::<u32>()?;
                let h = h.trim().parse::<u32>()?;
                if w == 0 || h == 0 || w > 16384 || h > 16384 || w as u64 * h as u64 > 32000000 {
                    return Err("Use positive dimensions up to 32 megapixels".into());
                }
                Ok((w, h))
            };
            let filter = image::imageops::FilterType::Triangle;
            // Crop before scaling to avoid huge intermediate images for panoramic inputs.
            let fill = |w: u32, h: u32| {
                let (iw, ih) = (img.width(), img.height());
                let cw = iw.min(((ih as u64 * w as u64 / h as u64) as u32).max(1));
                let ch = ih.min(((iw as u64 * h as u64 / w as u64) as u32).max(1));
                img.crop_imm((iw - cw) / 2, (ih - ch) / 2, cw, ch)
                    .resize_exact(w, h, filter)
            };
            match id {
                "imginfo" => {
                    result = format!("{} × {} px\n{:?}", img.width(), img.height(), img.color())
                }
                "imgcompress" => {
                    let q = opt.trim().parse::<u8>()?;
                    if !(1..=100).contains(&q) {
                        return Err("Quality must be 1–100".into());
                    }
                    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buffer, q)
                        .encode_image(&img.to_rgb8())?
                }
                _ => {
                    let output = match id {
                        "imgfit" => {
                            let (w, h) = dims()?;
                            img.resize(w, h, filter)
                        }
                        "imgresize" => {
                            let (w, h) = dims()?;
                            img.resize_exact(w, h, filter)
                        }
                        "imgcrop" => {
                            let (w, h) = dims()?;
                            fill(w, h)
                        }
                        "imgcroprect" => {
                            let parts: Vec<u32> = opt
                                .split(',')
                                .map(|p| p.trim().parse::<u32>())
                                .collect::<std::result::Result<Vec<_>, _>>()?;
                            if parts.len() != 4 {
                                return Err("Use x,y,width,height".into());
                            }
                            let (x, y, w, h) = (parts[0], parts[1], parts[2], parts[3]);
                            if w == 0 || h == 0 || x >= img.width() || y >= img.height() {
                                return Err("Crop region is outside the image".into());
                            }
                            let cw = w.min(img.width() - x);
                            let ch = h.min(img.height() - y);
                            img.crop_imm(x, y, cw, ch)
                        }
                        "imgtransform" => {
                            let parts: Vec<&str> = opt.split(',').map(|p| p.trim()).collect();
                            if parts.len() != 3 {
                                return Err("Use angle,flipH,flipV".into());
                            }
                            let angle = parts[0].parse::<i32>()?.rem_euclid(360);
                            let flip_h = parts[1] == "1" || parts[1].eq_ignore_ascii_case("true");
                            let flip_v = parts[2] == "1" || parts[2].eq_ignore_ascii_case("true");
                            let mut out = match angle {
                                90 => img.rotate90(),
                                180 => img.rotate180(),
                                270 => img.rotate270(),
                                0 => img,
                                _ => return Err("Angle must be a multiple of 90".into()),
                            };
                            if flip_h {
                                out = out.fliph();
                            }
                            if flip_v {
                                out = out.flipv();
                            }
                            out
                        }
                        "imgicon" => image::DynamicImage::ImageRgba8(fill(256, 256).into_rgba8()),
                        "imgavatar" => {
                            let mut rgba = fill(512, 512).into_rgba8();
                            for (x, y, p) in rgba.enumerate_pixels_mut() {
                                if (x as i32 - 256).pow(2) + (y as i32 - 256).pow(2) > 256 * 256 {
                                    p[3] = 0
                                }
                            }
                            image::DynamicImage::ImageRgba8(rgba)
                        }
                        "imgog" => fill(1200, 630),
                        "imgpost" => fill(1080, 1080),
                        "imgthumb" => fill(1280, 720),
                        "imggray" => img.grayscale(),
                        "imgrotate" => img.rotate90(),
                        "imgflip" => img.fliph(),
                        "imgvertical" => img.flipv(),
                        "imgblur" => img.blur(4.),
                        "imginvert" => {
                            let mut i = img;
                            i.invert();
                            i
                        }
                        "imgwebp" | "imgstrip" => img,
                        _ => return Err("Unknown image operation".into()),
                    };
                    let target_ext = dest
                        .and_then(|p| Path::new(p).extension())
                        .map(|e| e.to_string_lossy().to_ascii_lowercase());
                    if matches!(id, "imgcroprect" | "imgtransform")
                        && matches!(target_ext.as_deref(), Some("jpg" | "jpeg"))
                    {
                        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buffer, 92)
                            .encode_image(&output.to_rgb8())?;
                    } else {
                        let format = match id {
                            "imgicon" => image::ImageFormat::Ico,
                            "imgwebp" => image::ImageFormat::WebP,
                            "imgcroprect" | "imgtransform" => match target_ext.as_deref() {
                                Some("webp") => image::ImageFormat::WebP,
                                Some("bmp") => image::ImageFormat::Bmp,
                                Some("gif") => image::ImageFormat::Gif,
                                _ => image::ImageFormat::Png,
                            },
                            _ => image::ImageFormat::Png,
                        };
                        output.write_to(&mut buffer, format)?;
                    }
                }
            }
        }
    } else {
        if files.len() != 1 || std::fs::metadata(&files[0])?.len() > LIMIT as u64 {
            return Err("Select one UTF-8 file up to 4 MiB".into());
        }
        result = data_tool(id, &std::fs::read_to_string(&files[0])?)?;
    }
    if let Some(path) = dest {
        let dest_path = Path::new(path);
        let dest_canon = std::fs::canonicalize(dest_path).ok();
        let overwrites_source = files.iter().any(|src| {
            let src_path = Path::new(src);
            if src_path == dest_path {
                return true;
            }
            match (&dest_canon, std::fs::canonicalize(src_path).ok()) {
                (Some(d), Some(s)) => d == &s,
                _ => false,
            }
        });
        if overwrites_source {
            return Err("Choose a new filename to preserve the source file".into());
        }
        let data = if buffer.get_ref().is_empty() {
            result.as_bytes()
        } else {
            buffer.get_ref()
        };
        let mut out = File::create(dest_path)?;
        out.write_all(data)?;
        return Ok(format!("Saved {} bytes\n{}", data.len(), path));
    }
    if !buffer.get_ref().is_empty() {
        return Err("Choose an output path".into());
    }
    if result.len() > LIMIT {
        return Err("Result exceeds 4 MiB. Use Save instead.".into());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_operations() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = |name: &str| dir.path().join(name).display().to_string();
        image::RgbImage::new(32, 16).save(path("test.png"))?;
        for (name, option) in [
            ("imgfit", "10x10"),
            ("imgresize", "16x8"),
            ("imgcrop", "10x10"),
            ("imgcompress", "80"),
            ("imgicon", ""),
            ("imgstrip", ""),
            ("imggray", ""),
            ("imgrotate", ""),
            ("imgflip", ""),
            ("imgvertical", ""),
            ("imgblur", ""),
            ("imginvert", ""),
            ("imgavatar", ""),
            ("imgog", ""),
            ("imgpost", ""),
            ("imgthumb", ""),
            ("imgwebp", ""),
        ] {
            execute(name, option, &[path("test.png")], Some(&path(name)))?;
            image::ImageReader::open(path(name))?
                .with_guessed_format()?
                .decode()?;
        }
        for name in ["imginfo", "file64", "filehex", "filehash"] {
            assert!(!execute(name, "", &[path("test.png")], None)?.is_empty());
        }
        let source = r#"[{"k":"a"},{"k":"b"}]"#;
        for (encode, decode) in [
            ("pretty", "compact"),
            ("tojsonl", "jsonl"),
            ("totsv", "tsv"),
        ] {
            let output = data_tool(decode, &data_tool(encode, source)?)?;
            assert_eq!(data_tool("compact", &output)?, source);
        }
        Ok(())
    }
    #[test]
    fn data_roundtrip() -> Result<()> {
        let json = data_tool("csv", "name,value\n\"Hi, Bob\",002\n")?;
        assert_eq!(data_tool("csv", &data_tool("tocsv", &json)?)?, json);
        assert!(data_tool("csv", "a,a\n1,2").is_err());
        assert_eq!(data_tool("unyaml", &data_tool("yaml", &json)?)?, json);
        Ok(())
    }
    #[test]
    fn copies_only() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = |file: &str| dir.path().join(file).display().to_string();
        let files = [path("source.png")];
        image::RgbImage::new(100, 50).save(&files[0])?;
        let hash = execute("filehash", "", &files, None)?;
        assert!(execute("imgfit", "20x20", &files, Some(&files[0])).is_err());
        for (id, size) in [
            ("imgfit", (20, 10)),
            ("imgcrop", (20, 20)),
            ("imgrotate", (50, 100)),
            ("imgwebp", (100, 50)),
        ] {
            let out = path(id);
            execute(id, "20x20", &files, Some(&out))?;
            assert_eq!(
                image::ImageReader::open(out)?
                    .with_guessed_format()?
                    .into_dimensions()?,
                size
            );
        }
        execute("zip", "", &files, Some(&path("archive.zip")))?;
        assert_eq!(
            execute("filezip", "", &[path("archive.zip")], None)?,
            "source.png"
        );
        // Overwriting an existing non-source output file succeeds
        execute("imgcompress", " 82 ", &files, Some(&path("imgfit")))?;
        // Interactive crop rect and transform (rotate + flip)
        let cropped = path("cropped.jpg");
        execute("imgcroprect", "10,5,40,20", &files, Some(&cropped))?;
        assert_eq!(
            image::ImageReader::open(&cropped)?
                .with_guessed_format()?
                .into_dimensions()?,
            (40, 20)
        );
        let transformed = path("rotated.png");
        execute("imgtransform", "270,1,0", &files, Some(&transformed))?;
        assert_eq!(
            image::ImageReader::open(&transformed)?
                .with_guessed_format()?
                .into_dimensions()?,
            (50, 100)
        );
        // Duplicate filenames from different directories are deduplicated in ZIP
        std::fs::create_dir(dir.path().join("a"))?;
        std::fs::create_dir(dir.path().join("b"))?;
        let f1 = dir.path().join("a/notes.txt").display().to_string();
        let f2 = dir.path().join("b/notes.txt").display().to_string();
        std::fs::write(&f1, "one")?;
        std::fs::write(&f2, "two")?;
        execute("zip", "", &[f1, f2], Some(&path("dupes.zip")))?;
        assert_eq!(
            execute("filezip", "", &[path("dupes.zip")], None)?,
            "notes.txt\nnotes (2).txt"
        );
        assert_eq!(hash, execute("filehash", "", &files, None)?);
        Ok(())
    }
    #[test]
    fn pdf_pages() -> Result<()> {
        use lopdf::{dictionary, Document, Object};
        let dir = tempfile::tempdir()?;
        let path = |name: &str| dir.path().join(name).display().to_string();
        let mut doc = Document::with_version("1.7");
        let pages = doc.new_object_id();
        let page=doc.add_object(dictionary!{"Type"=>"Page","Parent"=>pages,"MediaBox"=>vec![0.into(),0.into(),300.into(),400.into()]});
        doc.objects.insert(
            pages,
            Object::Dictionary(
                dictionary! {"Type"=>"Pages","Count"=>1,"Kids"=>vec![page.into()],"Rotate"=>90},
            ),
        );
        let catalog = doc.add_object(dictionary! {"Type"=>"Catalog","Pages"=>pages});
        doc.trailer.set("Root", catalog);
        doc.save(path("a"))?;
        execute("pdfmerge", "", &[path("a"), path("a")], Some(&path("b")))?;
        assert_eq!(Document::load(path("b"))?.get_pages().len(), 2);
        execute("pdfsplit", "2", &[path("b")], Some(&path("c")))?;
        execute("pdfrotate", "", &[path("c")], Some(&path("d")))?;
        let doc = Document::load(path("d"))?;
        let pages = doc.get_pages();
        assert_eq!(pages.len(), 1);
        assert_eq!(
            doc.get_object(pages[&1])?
                .as_dict()?
                .get(b"Rotate")?
                .as_i64()?,
            180
        );
        Ok(())
    }
}
