use std::fs;
use std::path::Path;

use cxx_qt_build::{CxxQtBuilder, QmlFile, QmlModule};

/// The watch's QML module (`Yap.Wear`): the pages and components in
/// `native/wear/qml`, WatchTheme and WatchClock as singletons. `qml/preview`
/// (a desktop harness with stub Yap.Ui singletons) is not part of it.
///
/// cxx-qt-build keeps a module's files under the crate's folder, and these
/// live one level up with the design notes: they are mirrored into
/// `native/wear/rust/qml` (git-ignored) first, byte for byte and only when
/// they differ, so a build with no QML change touches nothing.
const SINGLETONS: &[&str] = &["WatchTheme.qml", "WatchClock.qml"];

fn main() {
    let source = Path::new("../qml");
    let mirror = Path::new("qml");
    fs::create_dir_all(mirror).expect("qml mirror folder");
    println!("cargo::rerun-if-changed=../qml");
    let mut names: Vec<String> = fs::read_dir(source)
        .expect("native/wear/qml")
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| name.ends_with(".qml"))
        .collect();
    names.sort();
    for name in &names {
        println!("cargo::rerun-if-changed=../qml/{name}");
        let text = fs::read(source.join(name)).expect("a QML file");
        if fs::read(mirror.join(name)).ok().as_deref() != Some(text.as_slice()) {
            fs::write(mirror.join(name), text).expect("mirrored QML file");
        }
    }
    // A file removed from the source leaves the module with it.
    for entry in fs::read_dir(mirror).expect("qml mirror").filter_map(Result::ok) {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !names.contains(&name) {
            let _ = fs::remove_file(entry.path());
        }
    }
    let files = names.iter().map(|name| {
        let file = QmlFile::from(format!("qml/{name}"));
        file.singleton(SINGLETONS.contains(&name.as_str()))
    });
    CxxQtBuilder::new_qml_module(QmlModule::new("Yap.Wear").qml_files(files)).build();
}
