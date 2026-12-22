//! A secret on its way out of the settings file (#28). While the credential
//! store refuses it, this is the only copy the app has: it must keep working,
//! and nothing may overwrite the old file until the secret is stored.

use std::sync::Mutex;

#[derive(Default)]
pub struct PendingSecret(Mutex<Option<String>>);

impl PendingSecret {
    pub const fn new() -> Self {
        Self(Mutex::new(None))
    }

    /// Store `value`, or keep it here when that fails.
    pub fn move_in(&self, value: &str, store: impl FnOnce(&str) -> Result<(), String>) -> Result<(), String> {
        let result = store(value);
        *self.lock() = result.is_err().then(|| value.to_string());
        result
    }

    /// Try again. `Ok` when nothing is waiting any more.
    pub fn retry(&self, store: impl FnOnce(&str) -> Result<(), String>) -> Result<(), String> {
        let mut waiting = self.lock();
        if let Some(value) = waiting.as_deref() {
            store(value)?;
            *waiting = None;
        }
        Ok(())
    }

    pub fn get(&self) -> Option<String> {
        self.lock().clone()
    }

    /// Replaced or deleted by the user, or no longer needed.
    pub fn clear(&self) {
        *self.lock() = None;
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<String>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_secret_stays_usable_until_it_is_stored() {
        let p = PendingSecret::new();
        assert!(p.move_in("s3cret", |_| Err("locked".into())).is_err());
        assert_eq!(p.get().as_deref(), Some("s3cret"));
        assert!(p.retry(|_| Err("locked".into())).is_err());
        assert_eq!(p.get().as_deref(), Some("s3cret"));

        let mut stored = String::new();
        p.retry(|v| {
            stored = v.into();
            Ok(())
        })
        .unwrap();
        assert_eq!(stored, "s3cret");
        assert_eq!(p.get(), None);
        // Nothing waiting: the store is not touched again.
        p.retry(|_| panic!("nothing to store")).unwrap();
    }

    #[test]
    fn a_stored_or_cleared_secret_is_not_kept() {
        let p = PendingSecret::new();
        p.move_in("a", |_| Ok(())).unwrap();
        assert_eq!(p.get(), None);
        p.move_in("a", |_| Err("locked".into())).unwrap_err();
        p.clear();
        assert_eq!(p.get(), None);
    }
}
