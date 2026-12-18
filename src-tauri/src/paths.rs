use std::{borrow::Cow, path::Path};

// Keep canonical paths intact for authorization and filesystem comparisons.
// Only drive and UNC paths have a normal spelling usable by shell clients.
fn strip_verbatim_prefix(path: &str) -> Cow<'_, str> {
    if let Some(rest) = path.strip_prefix(r"\\?\") {
        if rest
            .get(..4)
            .is_some_and(|s| s.eq_ignore_ascii_case(r"UNC\"))
        {
            return Cow::Owned(format!(r"\\{}", &rest[4..]));
        }
        if matches!(
            rest.as_bytes(),
            [b'a'..=b'z' | b'A'..=b'Z', b':', b'\\', ..]
        ) {
            return Cow::Borrowed(rest);
        }
    }
    Cow::Borrowed(path)
}

pub(crate) fn process_path(path: &Path) -> Cow<'_, Path> {
    if cfg!(windows) {
        if let Some(value) = path.to_str() {
            return match strip_verbatim_prefix(value) {
                Cow::Borrowed(s) => Cow::Borrowed(Path::new(s)),
                Cow::Owned(s) => Cow::Owned(s.into()),
            };
        }
    }
    Cow::Borrowed(path)
}

pub(crate) fn display_path(path: &Path) -> String {
    process_path(path).to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_windows_drives_and_shares_once() {
        for (input, expected) in [
            (r"\\?\C:\Users\Zoë Smith", r"C:\Users\Zoë Smith"),
            (r"\\?\d:\", r"d:\"),
            (r"\\?\UNC\server\share\a", r"\\server\share\a"),
            (r"\\?\unc\server\share", r"\\server\share"),
        ] {
            assert_eq!(strip_verbatim_prefix(input), expected);
            assert_eq!(strip_verbatim_prefix(expected), expected);
        }
    }

    #[test]
    fn preserve_devices_and_unrelated_paths() {
        for path in [
            r"\\.\pipe\test",
            r"\\?\Volume{abc}\dir",
            "/work",
            r"dir\\?\C:\x",
            "",
        ] {
            assert_eq!(strip_verbatim_prefix(path), path);
        }
    }

    #[test]
    fn only_convert_when_launching_on_windows() {
        let path = Path::new(r"\\?\C:\work");
        assert_eq!(
            display_path(path),
            if cfg!(windows) {
                r"C:\work"
            } else {
                r"\\?\C:\work"
            }
        );
    }
}
