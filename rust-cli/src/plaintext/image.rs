use super::{MAX_IMAGE_BYTES, pixels_within};
use crate::error::{Error, Result};
use exif::{In, Reader, Tag};
use imagesize::{ImageSize, ImageType};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::{Cursor, Read};
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Copy)]
pub enum ImageSource<'a> {
    Directory(&'a Path),
    Memory(&'a HashMap<String, Vec<u8>>),
}

pub struct CheckedImage {
    pub point: usize,
    pub index: usize,
    pub path: String,
    pub width: u64,
    pub height: u64,
    pub size: usize,
    pub image_type: &'static str,
    pub caption: String,
    file: PathBuf,
    hash: [u8; 32],
}

impl CheckedImage {
    pub fn field(&self) -> String {
        field(self.point, self.index)
    }

    // Reopen the file when encrypting, so a brief with large images need only hold one at a time.
    pub fn read(&self, source: ImageSource<'_>) -> Result<Vec<u8>> {
        if let Ok(bytes) = read_image(source, &self.file, &self.path)
            && bytes.len() == self.size
            && hash(&bytes) == self.hash
        {
            return Ok(bytes);
        }
        Err(Error::new(format!(
            "`{}.path` is {}, which changed while the brief was being sent. Post it again.",
            self.field(),
            self.path,
        ))
        .with_log(format!(
            "`{}.path` changed while the brief was being sent.",
            self.field()
        )))
    }
}

pub fn check_images(draft: &Value, source: ImageSource<'_>) -> Result<Vec<CheckedImage>> {
    let points = draft["points"].as_array().expect("validated points");
    let mut checked = Vec::new();
    for (point, value) in points.iter().enumerate() {
        let images = value["images"].as_array().expect("validated images");
        for (index, image) in images.iter().enumerate() {
            checked.push(check_image(image, point, index, source)?);
        }
    }
    Ok(checked)
}

fn check_image(
    image: &Value,
    point: usize,
    index: usize,
    source: ImageSource<'_>,
) -> Result<CheckedImage> {
    let path = image["path"].as_str().expect("validated image path");
    let caption = image["caption"].as_str().expect("validated image caption");
    let file = match source {
        ImageSource::Directory(base) => resolved_path(&base.join(path)),
        ImageSource::Memory(_) => PathBuf::from(path),
    };
    // The log names the field, never the agent's path.
    let fail = |why: &str, logged: &str| {
        Error::new(format!(
            "`{}.path` is {path}, which {why}",
            field(point, index)
        ))
        .with_log(format!("`{}.path` {logged}.", field(point, index)))
    };
    let bytes = read_image(source, &file, path).map_err(|problem| {
        fail(
            &format!("{problem} (looked for {}).", file.display()),
            problem,
        )
    })?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(fail("is over 10 MB, the limit.", "is over 10 MB"));
    }
    let (image_type, width, height) = inspect_image(&bytes).ok_or_else(|| {
        fail(
            "is not a PNG, JPEG, WebP or GIF image.",
            "is not a PNG, JPEG, WebP or GIF image",
        )
    })?;
    if !pixels_within(width, height) {
        return Err(fail(
            "is over 50,000,000 pixels, the limit.",
            "is over 50,000,000 pixels",
        ));
    }
    Ok(CheckedImage {
        point,
        index,
        path: path.to_owned(),
        width,
        height,
        size: bytes.len(),
        image_type,
        caption: caption.to_owned(),
        file,
        hash: hash(&bytes),
    })
}

fn field(point: usize, index: usize) -> String {
    format!("points[{point}].images[{index}]")
}

fn hash(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

fn resolved_path(path: &Path) -> PathBuf {
    let absolute = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let mut resolved = PathBuf::new();
    for part in absolute.components() {
        if part == Component::ParentDir {
            resolved.pop();
        } else {
            resolved.push(part);
        }
    }
    resolved
}

fn read_image(
    source: ImageSource<'_>,
    file: &Path,
    path: &str,
) -> std::result::Result<Vec<u8>, &'static str> {
    let cap = MAX_IMAGE_BYTES + 1;
    match source {
        ImageSource::Memory(images) => {
            let image = images.get(path).ok_or("does not exist")?;
            Ok(image[..image.len().min(cap)].to_vec())
        }
        ImageSource::Directory(_) => {
            let mut options = OpenOptions::new();
            options.read(true);
            // On Unix a named pipe must be rejected without waiting for another process to open it.
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.custom_flags(libc::O_NONBLOCK);
            }
            let file = options.open(file).map_err(|_| "does not exist")?;
            if !file.metadata().is_ok_and(|metadata| metadata.is_file()) {
                return Err("is not a regular file");
            }
            let mut bytes = Vec::new();
            file.take(cap as u64)
                .read_to_end(&mut bytes)
                .map_err(|_| "is not a regular file")?;
            Ok(bytes)
        }
    }
}

fn inspect_image(bytes: &[u8]) -> Option<(&'static str, u64, u64)> {
    let image_type = imagesize::image_type(bytes).ok()?;
    // The library reads dimensions from a short header. Check each signature before trusting it.
    let mime = match image_type {
        ImageType::Gif if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") => {
            "image/gif"
        }
        ImageType::Jpeg => "image/jpeg",
        ImageType::Png if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => "image/png",
        ImageType::Webp if valid_webp_header(bytes) => "image/webp",
        _ => return None,
    };
    let ImageSize {
        mut width,
        mut height,
    } = if image_type == ImageType::Png {
        png_size(bytes)?
    } else {
        imagesize::blob_size(bytes).ok()?
    };
    if image_type == ImageType::Webp && bytes.get(12..16) == Some(b"VP8 ") {
        // The two lossy WebP dimension fields each hold a 2-bit scale factor above the size.
        width &= 0x3fff;
        height &= 0x3fff;
    }
    if width == 0 || height == 0 {
        return None;
    }
    if matches!(image_type, ImageType::Jpeg | ImageType::Png) && rotated(bytes) {
        std::mem::swap(&mut width, &mut height);
    }
    Some((mime, width as u64, height as u64))
}

fn png_size(bytes: &[u8]) -> Option<ImageSize> {
    let at = if bytes.get(12..16)? == b"CgBI" {
        28
    } else {
        12
    };
    if bytes.get(at..at + 4)? != b"IHDR" {
        return None;
    }
    // CgBI PNGs produced by Apple's older tools place IHDR after a CgBI chunk.
    let width = u32::from_be_bytes(bytes.get(at + 4..at + 8)?.try_into().ok()?);
    let height = u32::from_be_bytes(bytes.get(at + 8..at + 12)?.try_into().ok()?);
    Some(ImageSize {
        width: width as usize,
        height: height as usize,
    })
}

fn valid_webp_header(bytes: &[u8]) -> bool {
    match bytes.get(12..16) {
        Some(b"VP8 ") => bytes.get(23..26) == Some(b"\x9d\x01\x2a"),
        Some(b"VP8L") => bytes.get(20) == Some(&0x2f),
        Some(b"VP8X") => bytes.get(20).is_some_and(|flags| flags & 0xc1 == 0),
        _ => false,
    }
}

fn rotated(bytes: &[u8]) -> bool {
    let Ok(exif) = Reader::new().read_from_container(&mut Cursor::new(bytes)) else {
        return false;
    };
    exif.get_field(Tag::Orientation, In::PRIMARY)
        .and_then(|field| field.value.get_uint(0))
        .is_some_and(|orientation| (5..=8).contains(&orientation))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn image_size_uses_canvas_and_exif_orientation() {
        let directory = Path::new(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/vectors/validation/images"
        ));
        for (file, mime, width, height) in [
            ("honest.png", "image/png", 12, 8),
            ("honest.gif", "image/gif", 12, 8),
            ("honest.webp", "image/webp", 12, 8),
            ("small-first-frame.gif", "image/gif", 64, 48),
            ("canvas-at-the-limit.gif", "image/gif", 10_000, 5_000),
            ("with-preview.jpeg", "image/jpeg", 1280, 640),
            ("orientation-6.jpeg", "image/jpeg", 8, 16),
        ] {
            let image = check_image(
                &json!({"path":file,"caption":""}),
                0,
                0,
                ImageSource::Directory(directory),
            )
            .unwrap();
            assert_eq!(
                (image.image_type, image.width, image.height),
                (mime, width, height),
                "{file}"
            );
        }
        for file in [
            "canvas-over-the-limit.gif",
            "jpeg-too-many-pixels.jpeg",
            "png-header-unreadable.png",
            "gif-signature-broken.gif",
            "webp-read-as-heic.webp",
            "webp-shorter-than-12.webp",
        ] {
            assert!(
                check_image(
                    &json!({"path":file,"caption":""}),
                    0,
                    0,
                    ImageSource::Directory(directory)
                )
                .is_err(),
                "{file}"
            );
        }
    }
}
