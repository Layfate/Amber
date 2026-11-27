// On Windows, give amber-agent.exe the Amber icon and file details, so it doesn't
// show up as a blank program in Explorer, Task Manager or the install folder.
fn main() {
    println!("cargo:rerun-if-changed=../src-tauri/icons/icon.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    let mut res = tauri_winres::WindowsResource::new();
    res.set_icon("../src-tauri/icons/icon.ico")
        .set("ProductName", "Amber")
        .set("FileDescription", "Amber agent")
        .set("CompanyName", "Zense")
        .set("LegalCopyright", "Copyright © 2026 Zense");
    res.compile().expect("failed to embed the Windows icon in amber-agent.exe");
}
