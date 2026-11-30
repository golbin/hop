use std::collections::HashMap;
use std::sync::Mutex;

#[derive(Default)]
pub struct PendingOpenPaths(Mutex<WindowAssignments>);

#[derive(Default)]
struct WindowAssignments {
    main_claimed: bool,
    paths: HashMap<String, String>,
}

impl PendingOpenPaths {
    /// Reserve one path per editor and return the labels of windows that need creating.
    pub fn assign(&self, paths: Vec<String>) -> Vec<String> {
        let mut state = self.0.lock().expect("window assignments poisoned");
        let mut new_windows = Vec::new();
        for path in paths {
            let label = if state.main_claimed {
                let label = crate::windows::new_editor_window_label();
                new_windows.push(label.clone());
                label
            } else {
                state.main_claimed = true;
                "main".into()
            };
            state.paths.insert(label, path);
        }
        new_windows
    }

    pub fn take_for_window(&self, label: &str) -> Option<String> {
        let mut state = self.0.lock().expect("window assignments poisoned");
        if label == "main" {
            state.main_claimed = true;
        }
        state.paths.remove(label)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cold_launch_assigns_one_path_per_window() {
        let queue = PendingOpenPaths::default();
        let labels = queue.assign(vec!["first.hwp".into(), "second.hwpx".into()]);
        assert_eq!(labels.len(), 1);
        assert_eq!(queue.take_for_window("other"), None);
        assert_eq!(
            queue.take_for_window(&labels[0]).as_deref(),
            Some("second.hwpx")
        );
        assert_eq!(queue.take_for_window("main").as_deref(), Some("first.hwp"));
        assert_eq!(queue.take_for_window("main"), None);
    }

    #[test]
    fn ready_editor_is_never_reused() {
        let queue = PendingOpenPaths::default();
        assert_eq!(queue.take_for_window("main"), None);
        let labels = queue.assign(vec!["later.hwp".into()]);
        assert_eq!(labels.len(), 1);
        assert_eq!(queue.take_for_window("main"), None);
        assert_eq!(
            queue.take_for_window(&labels[0]).as_deref(),
            Some("later.hwp")
        );
    }
}
