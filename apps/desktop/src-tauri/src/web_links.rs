use tauri::Url;

fn web_url(uri: &str) -> Option<Url> {
    let url = Url::parse(uri).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(url)
}

#[tauri::command]
pub fn open_web_link(uri: String) -> Result<(), String> {
    let url = web_url(&uri).ok_or_else(|| crate::ui_text::text("link.invalid").to_string())?;
    open::that_detached(url.as_str())
        .map_err(|_| crate::ui_text::text("link.openFailed").to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_only_web_addresses_without_credentials() {
        for uri in ["https://example.com/doc?q=1#page", "http://example.com"] {
            assert!(web_url(uri).is_some());
        }
        for uri in [
            "file:///tmp/document",
            "example.com",
            "javascript:void(0)",
            "https://user:pw@example.com",
        ] {
            assert!(web_url(uri).is_none());
        }
    }
}
