//! The app icon ships in many files: PNGs for Linux, the tray and the About menu,
//! `icon.icns` for the macOS Dock, `icon.ico` for Windows. The Dock kept a white
//! edge after a fix once because only the 1024 entry of `icon.icns` was redrawn
//! while the sizes the Dock actually shows were left stale. These tests hold every
//! file to the one source: regenerate them together with
//! `cargo tauri icon icons/myssh-source.png`.

use std::path::Path;

const MANIFEST_DIR: &str = env!("CARGO_MANIFEST_DIR");

fn read(rel: &str) -> Vec<u8> {
    let path = Path::new(MANIFEST_DIR).join(rel);
    std::fs::read(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

/// Width and height from a PNG's IHDR chunk.
fn png_size(bytes: &[u8]) -> (u32, u32) {
    assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n", "not a PNG");
    let be = |at: usize| u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap());
    (be(16), be(20))
}

/// `(type, payload)` of every entry in an `.icns` file.
fn icns_entries(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    assert_eq!(&bytes[..4], b"icns", "not an icns file");
    let mut entries = Vec::new();
    let mut at = 8;
    while at + 8 <= bytes.len() {
        let kind = String::from_utf8_lossy(&bytes[at..at + 4]).into_owned();
        let len = u32::from_be_bytes(bytes[at + 4..at + 8].try_into().unwrap()) as usize;
        assert!(
            len >= 8 && at + len <= bytes.len(),
            "corrupt icns entry {kind}"
        );
        entries.push((kind, bytes[at + 8..at + len].to_vec()));
        at += len;
    }
    entries
}

#[test]
fn every_png_has_the_size_its_name_says() {
    for (file, size) in [
        ("icons/32x32.png", 32),
        ("icons/64x64.png", 64),
        ("icons/128x128.png", 128),
        ("icons/128x128@2x.png", 256),
        ("icons/icon.png", 512),
    ] {
        assert_eq!(png_size(&read(file)), (size, size), "{file}");
    }
}

#[test]
fn the_dock_icon_sizes_are_the_shipped_pngs() {
    let icns = icns_entries(&read("icons/icon.icns"));
    let entry = |kind: &str| {
        icns.iter()
            .find(|(k, _)| k == kind)
            .map(|(_, payload)| payload.clone())
            .unwrap_or_else(|| panic!("icon.icns has no {kind} entry"))
    };
    // The entries the Dock, Finder and the app switcher draw from.
    for (kind, file) in [
        ("ic11", "icons/32x32.png"),
        ("ic12", "icons/64x64.png"),
        ("ic07", "icons/128x128.png"),
        ("ic08", "icons/128x128@2x.png"),
        ("ic13", "icons/128x128@2x.png"),
        ("ic09", "icons/icon.png"),
        ("ic14", "icons/icon.png"),
    ] {
        assert!(
            entry(kind) == read(file),
            "icon.icns {kind} differs from {file}: regenerate every icon from \
             icons/myssh-source.png, not one size"
        );
    }
    assert_eq!(png_size(&entry("ic10")), (1024, 1024), "icon.icns ic10");
}

#[test]
fn the_dock_icon_plate_is_a_centered_square() {
    let icns = icns_entries(&read("icons/icon.icns"));
    let (_, png) = icns
        .iter()
        .find(|(kind, _)| kind == "ic10")
        .expect("icon.icns has no 1024 px entry");
    let icon = tauri::image::Image::from_bytes(png).expect("decode icon.icns ic10");
    let width = icon.width() as usize;
    let (mut left, mut top, mut right, mut bottom) = (width, icon.height() as usize, 0, 0);

    // Measure the plate at 50% opacity to include the antialiased boundary.
    for (index, pixel) in icon.rgba().as_chunks::<4>().0.iter().enumerate() {
        if pixel[3] >= 128 {
            let x = index % width;
            let y = index / width;
            left = left.min(x);
            top = top.min(y);
            right = right.max(x + 1);
            bottom = bottom.max(y + 1);
        }
    }

    assert_eq!(
        (left, top, right, bottom),
        (100, 100, 924, 924),
        "the centered 824 px plate keeps MySSH's artwork at full size on macOS 26"
    );
}

#[test]
fn the_in_app_logo_is_the_icon_source() {
    assert!(
        read("ui/static/myssh-icon.png") == read("icons/myssh-source.png"),
        "ui/static/myssh-icon.png (sidebar logo, favicon) differs from icons/myssh-source.png"
    );
}
